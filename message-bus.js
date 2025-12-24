import { EventEmitter } from 'events';
import { writeFileSync, readFileSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MESSAGES_FILE = path.join(__dirname, 'exchange', 'messages.json');

export class MessageBus extends EventEmitter {
  constructor() {
    super();
    this.messages = [];
    this.messageId = 0;
    this.load();
  }

  // メッセージを読み込み
  load() {
    try {
      if (existsSync(MESSAGES_FILE)) {
        const data = readFileSync(MESSAGES_FILE, 'utf-8');
        const parsed = JSON.parse(data);
        this.messages = parsed.messages || [];
        this.messageId = parsed.lastId || 0;
      }
    } catch {
      this.messages = [];
    }
  }

  // メッセージを保存
  save() {
    writeFileSync(MESSAGES_FILE, JSON.stringify({
      lastId: this.messageId,
      messages: this.messages.slice(-100) // 最新100件のみ保持
    }, null, 2));
  }

  // メッセージを送信
  send(from, to, type, payload) {
    const message = {
      id: `msg-${++this.messageId}`,
      timestamp: new Date().toISOString(),
      from,
      to,
      type,
      payload,
      status: 'pending'
    };

    this.messages.push(message);
    this.save();
    this.emit('message', message);

    return message;
  }

  // エージェント宛のメッセージを取得
  getMessagesFor(agentName) {
    return this.messages.filter(m =>
      m.to === agentName && m.status === 'pending'
    );
  }

  // メッセージを処理済みにする
  markProcessed(messageId) {
    const msg = this.messages.find(m => m.id === messageId);
    if (msg) {
      msg.status = 'processed';
      this.save();
    }
  }

  // 返信を送信
  reply(originalMessageId, from, payload) {
    const original = this.messages.find(m => m.id === originalMessageId);
    if (!original) return null;

    return this.send(from, original.from, 'response', {
      replyTo: originalMessageId,
      ...payload
    });
  }

  // メッセージ履歴を取得
  getHistory(limit = 50) {
    return this.messages.slice(-limit);
  }

  // クリア
  clear() {
    this.messages = [];
    this.messageId = 0;
    this.save();
  }
}

// エージェントが使う通信プロトコル
export const MessageTypes = {
  // リクエスト
  REQUEST_REVIEW: 'request_review',     // Worker → Reviewer
  REQUEST_FIX: 'request_fix',           // Reviewer → Fixer
  REQUEST_HELP: 'request_help',         // Any → Any

  // レスポンス
  REVIEW_RESULT: 'review_result',       // Reviewer → Worker
  FIX_COMPLETE: 'fix_complete',         // Fixer → Reviewer

  // 通知
  TASK_COMPLETE: 'task_complete',       // Any → System
  TASK_FAILED: 'task_failed',           // Any → System

  // 呼び出し
  INVOKE_AGENT: 'invoke_agent',         // Any → System (エージェント起動要求)
};
