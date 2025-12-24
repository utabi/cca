import { execSync } from 'child_process';
import { writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXCHANGE_DIR = path.join(__dirname, 'exchange');
const PLAYGROUND_DIR = path.join(__dirname, 'playground');

// Claudeエージェントを実行
function runAgent(name, prompt, tools = 'Read,Write,Edit,Bash,Glob') {
  console.log(`\n🤖 [${name}] 開始...\n`);

  const cmd = `claude -p ${JSON.stringify(prompt)} --output-format text --allowedTools "${tools}" --max-turns 10`;

  try {
    const output = execSync(cmd, {
      cwd: PLAYGROUND_DIR,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 60000 // 60秒タイムアウト
    });

    console.log(output);
    console.log(`✅ [${name}] 完了\n`);
    return output;
  } catch (err) {
    console.error(`❌ [${name}] エラー:`, err.message);
    return err.stdout || '';
  }
}

// メイン
function main(task) {
  console.log('='.repeat(50));
  console.log('🚀 協働エージェント開始');
  console.log('='.repeat(50));
  console.log(`タスク: ${task}\n`);

  // Analyst が計画
  const plan = runAgent(
    'Analyst',
    `タスクを分析し、実装手順を3-5ステップで示してください（コードは書かない）。\n\nタスク: ${task}`,
    'Read,Glob'
  );

  writeFileSync(path.join(EXCHANGE_DIR, 'plan.txt'), plan);

  // Implementer が実装
  runAgent(
    'Implementer',
    `以下の計画に従って ${PLAYGROUND_DIR} に実装してください。\n\n${plan}`,
    'Read,Write,Edit,Bash'
  );

  console.log('='.repeat(50));
  console.log('🎉 完了! 結果:', PLAYGROUND_DIR);
  console.log('='.repeat(50));
}

const task = process.argv.slice(2).join(' ') || 'Hello World';
main(task);
