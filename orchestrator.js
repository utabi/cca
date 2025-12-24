import { execSync } from 'child_process';
import { EventEmitter } from 'events';
import { readdirSync, mkdirSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { MessageBus, MessageTypes } from './message-bus.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLAYGROUND_DIR = path.join(__dirname, 'playground');

// エージェント定義
const AGENT_CONFIGS = {
  Planner: {
    tools: 'Read,Glob,Grep',
    role: 'タスク分析・サブタスク分割担当',
    canCall: ['Worker']
  },
  Worker: {
    tools: 'Read,Write,Edit,Bash,Glob',
    role: '実装・修正担当',
    canCall: ['Reviewer', 'Worker']
  },
  Reviewer: {
    tools: 'Read,Glob,Grep,Bash',
    role: 'コードレビュー担当',
    canCall: ['Worker']
  }
};

export class Orchestrator extends EventEmitter {
  constructor() {
    super();
    this.agents = new Map();
    this.agentIdCounter = 0;
    this.messageBus = new MessageBus();
    this.currentProjectDir = null;
    this.currentTask = null;

    // メッセージバスのイベントを転送
    this.messageBus.on('message', (msg) => {
      this.emit('message', msg);
      this.log('MessageBus', `${msg.from} → ${msg.to}: ${msg.type}`, 'message');
    });
  }

  // プロジェクトフォルダを作成
  createProjectDir(task) {
    // タスクから短いプロジェクト名を生成
    const timestamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const safeName = task
      .replace(/[^a-zA-Z0-9]/g, '_')
      .substring(0, 30)
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');

    const projectName = `${timestamp}_${safeName || 'project'}`;
    const projectDir = path.join(PLAYGROUND_DIR, projectName);

    if (!existsSync(projectDir)) {
      mkdirSync(projectDir, { recursive: true });
    }

    this.currentProjectDir = projectDir;
    this.currentTask = task;
    this.log('System', `プロジェクト作成: ${projectName}`, 'system');

    return projectDir;
  }

  // ログを送信
  log(agentName, message, type = 'output') {
    const logEntry = {
      timestamp: new Date().toISOString(),
      agent: agentName,
      type,
      message
    };
    this.emit('log', logEntry);
  }

  // エージェント状態を更新
  updateAgentStatus(id, status, task = null) {
    const agent = this.agents.get(id);
    if (agent) {
      agent.status = status;
      if (task) agent.currentTask = task;
      this.emit('status', this.getStatus());
    }
  }

  // Claudeエージェントを実行
  async runAgent(name, prompt, tools = 'Read,Write,Edit,Bash,Glob') {
    const id = ++this.agentIdCounter;
    const baseName = name.replace(/-\d+$/, '');

    this.agents.set(id, {
      id,
      name,
      status: 'working',
      currentTask: prompt.substring(0, 80),
      startTime: Date.now()
    });

    this.emit('status', this.getStatus());
    this.log(name, '実行中...', 'start');

    // エージェント間通信の説明を追加
    const agentConfig = AGENT_CONFIGS[baseName] || {};
    const communicationGuide = agentConfig.canCall?.length
      ? `\n\n【他エージェントへの依頼方法】
あなたは以下のエージェントに依頼できます: ${agentConfig.canCall.join(', ')}
依頼する場合は、出力の最後に以下の形式で記述してください:
[CALL:エージェント名] 依頼内容`
      : '';

    const fullPrompt = prompt + communicationGuide;
    const cmd = `claude -p ${JSON.stringify(fullPrompt)} --output-format text --allowedTools "${tools}" --max-turns 10`;
    const workDir = this.currentProjectDir || PLAYGROUND_DIR;

    try {
      const output = execSync(cmd, {
        cwd: workDir,
        encoding: 'utf-8',
        timeout: 300000, // 5分
        maxBuffer: 10 * 1024 * 1024,
        env: {
          ...process.env,
          PATH: `/Users/claude/.npm-global/bin:${process.env.PATH}`
        }
      });

      // 出力を行ごとにログ
      const lines = output.split('\n').filter(l => l.trim());
      for (const line of lines) {
        this.log(name, line, 'text');
      }

      this.updateAgentStatus(id, 'completed');
      this.log(name, '完了', 'end');

      // 他エージェントへの呼び出しをパース
      const callMatch = output.match(/\[CALL:(\w+(?:-\d+)?)\]\s*(.+)/s);
      if (callMatch) {
        const [, targetAgent, request] = callMatch;
        this.messageBus.send(name, targetAgent, MessageTypes.INVOKE_AGENT, { request });
      }

      setTimeout(() => this.agents.delete(id), 3000);
      return { output, code: 0 };
    } catch (err) {
      const output = err.stdout || '';
      // エラー時も出力があればログに表示
      if (output) {
        const lines = output.split('\n').filter(l => l.trim());
        for (const line of lines) {
          this.log(name, line, 'text');
        }
      }

      this.updateAgentStatus(id, 'error');
      this.log(name, `エラー: ${err.message?.substring(0, 100)}`, 'error');
      setTimeout(() => this.agents.delete(id), 3000);
      return { output, code: 1 };
    }
  }

  // Plannerでタスクを分析・分割
  async planTask(task) {
    this.log('System', `タスク受信: ${task}`, 'system');

    const prompt = `あなたはタスク分析担当です。以下のタスクを分析し、並列実行可能なサブタスクに分割してください。

タスク: ${task}

以下のJSON形式で出力してください（必ずこの形式で）:
{
  "analysis": "タスクの簡単な分析",
  "subtasks": [
    {"id": 1, "task": "具体的なサブタスク1", "parallel": true},
    {"id": 2, "task": "具体的なサブタスク2", "parallel": true}
  ]
}

ルール:
- サブタスクは1-4個に分割
- 各サブタスクは独立して実行可能なものにする
- parallelがtrueなら並列実行可能
- シンプルなタスクは1つでOK`;

    const result = await this.runAgent('Planner', prompt, 'Read,Glob,Grep');

    try {
      const jsonMatch = result.output.match(/\{[\s\S]*"subtasks"[\s\S]*\}/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]);
      }
    } catch (e) {
      this.log('System', `JSON解析エラー: ${e.message}`, 'error');
    }

    return {
      analysis: 'シンプルタスク',
      subtasks: [{ id: 1, task, parallel: false }]
    };
  }

  // Workerでサブタスクを実行
  async executeSubtask(subtask, workerId) {
    const workerName = `Worker-${workerId}`;
    const workDir = this.currentProjectDir || PLAYGROUND_DIR;

    const prompt = `あなたは実装担当です。以下のタスクを実装してください。

タスク: ${subtask.task}

作業ディレクトリ: ${workDir}
- ファイルはこのディレクトリに作成
- 完了したら結果を報告
- 作成したファイルのパスを明記してください`;

    const result = await this.runAgent(workerName, prompt, 'Read,Write,Edit,Bash,Glob');

    // 作成されたファイルを特定
    const files = this.getCreatedFiles();

    // Reviewerへメッセージ送信
    this.messageBus.send(workerName, 'Reviewer', MessageTypes.REQUEST_REVIEW, {
      subtask: subtask.task,
      files,
      output: result.output.substring(0, 500)
    });

    return result;
  }

  // Reviewerでコードレビュー
  async reviewCode(files, context) {
    const fileList = files.join('\n- ');

    const prompt = `あなたはコードレビュー担当です。以下のファイルをレビューしてください。

レビュー対象ファイル:
- ${fileList}

コンテキスト: ${context}

チェック項目:
1. コードの正確性
2. エラーハンドリング
3. コードスタイル
4. パフォーマンス

以下のJSON形式で結果を出力してください:
{
  "approved": true/false,
  "summary": "レビュー結果の要約",
  "issues": [
    {"file": "ファイル名", "line": 行番号, "severity": "high/medium/low", "message": "問題の説明"}
  ]
}

問題がなければ approved: true、問題があれば approved: false で issues に詳細を記載。`;

    const result = await this.runAgent('Reviewer', prompt, 'Read,Glob,Grep,Bash');

    try {
      const jsonMatch = result.output.match(/\{[\s\S]*"approved"[\s\S]*\}/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]);
      }
    } catch (e) {
      this.log('System', `レビュー結果パースエラー: ${e.message}`, 'error');
    }

    return { approved: true, summary: 'レビュー完了', issues: [] };
  }

  // Workerで問題修正（レビュー後の修正）
  async fixIssues(issues, workerId = 0) {
    const workerName = `Worker-${workerId}`;
    const issueList = issues.map(i =>
      `- ${i.file}:${i.line} [${i.severity}] ${i.message}`
    ).join('\n');
    const workDir = this.currentProjectDir || PLAYGROUND_DIR;

    const prompt = `あなたは実装担当です。レビューで指摘された問題を修正してください。

修正が必要な問題:
${issueList}

作業ディレクトリ: ${workDir}
- 各問題を順番に修正
- 修正内容を報告`;

    const result = await this.runAgent(workerName, prompt, 'Read,Write,Edit,Bash,Glob');

    // 修正完了をReviewerに通知
    this.messageBus.send(workerName, 'Reviewer', MessageTypes.FIX_COMPLETE, {
      fixedIssues: issues.length,
      output: result.output.substring(0, 500)
    });

    return result;
  }

  // プロジェクトの作成ファイルを取得
  getCreatedFiles() {
    const workDir = this.currentProjectDir || PLAYGROUND_DIR;
    try {
      const files = readdirSync(workDir)
        .filter(f => !f.startsWith('.') && !f.startsWith('__'))
        .map(f => path.join(workDir, f));
      return files;
    } catch {
      return [];
    }
  }

  // README.mdを生成
  async generateReadme() {
    const workDir = this.currentProjectDir;
    if (!workDir) return;

    const files = this.getCreatedFiles().filter(f => !f.endsWith('README.md'));
    const fileList = files.map(f => path.basename(f)).join(', ');

    const prompt = `プロジェクトのREADME.mdを作成してください。

タスク: ${this.currentTask}
作成されたファイル: ${fileList}
作業ディレクトリ: ${workDir}

README.mdに含める内容:
- プロジェクト概要
- 作成されたファイルの説明
- 使い方（必要に応じて）

${workDir}/README.md に出力してください。`;

    await this.runAgent('Worker-README', prompt, 'Read,Write,Edit,Glob');
  }

  // メインタスク実行
  async executeTask(task) {
    this.log('System', '=== タスク実行開始 ===', 'system');
    this.messageBus.clear();

    // 0. プロジェクトフォルダを作成
    this.createProjectDir(task);

    // 1. 計画フェーズ
    const plan = await this.planTask(task);
    this.log('System', `計画完了: ${plan.subtasks.length}個のサブタスク`, 'system');

    // 2. 実装フェーズ
    const parallelTasks = plan.subtasks.filter(s => s.parallel);
    const sequentialTasks = plan.subtasks.filter(s => !s.parallel);

    const workerResults = [];

    if (parallelTasks.length > 0) {
      this.log('System', `並列実行: ${parallelTasks.length}ワーカー`, 'system');
      const results = await Promise.all(
        parallelTasks.map((subtask, i) => this.executeSubtask(subtask, i + 1))
      );
      workerResults.push(...results);
    }

    for (const subtask of sequentialTasks) {
      const result = await this.executeSubtask(subtask, 0);
      workerResults.push(result);
    }

    // 3. レビューフェーズ
    this.log('System', '=== レビューフェーズ ===', 'system');
    const files = this.getCreatedFiles();

    if (files.length > 0) {
      const review = await this.reviewCode(files, task);

      if (!review.approved && review.issues?.length > 0) {
        // 4. 修正フェーズ
        this.log('System', `問題発見: ${review.issues.length}件 → 修正開始`, 'system');
        await this.fixIssues(review.issues);

        // 再レビュー
        this.log('System', '=== 再レビュー ===', 'system');
        const reReview = await this.reviewCode(files, '修正後の確認');
        this.log('System', `再レビュー結果: ${reReview.approved ? '承認' : '要修正'}`, 'system');
      } else {
        this.log('System', `レビュー結果: 承認 - ${review.summary}`, 'system');
      }
    }

    // 5. README.md生成
    this.log('System', '=== README.md生成 ===', 'system');
    await this.generateReadme();

    this.log('System', '=== タスク完了 ===', 'system');
    this.log('System', `プロジェクト保存先: ${this.currentProjectDir}`, 'system');
    return { success: true, plan, projectDir: this.currentProjectDir };
  }

  // 現在の状態を取得
  getStatus() {
    return {
      agents: Array.from(this.agents.values()),
      messages: this.messageBus.getHistory(20)
    };
  }
}
