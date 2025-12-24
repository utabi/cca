// WebSocket接続
let ws = null;
let reconnectTimer = null;

// DOM要素
const connectionStatus = document.getElementById('connection-status');
const taskForm = document.getElementById('task-form');
const taskText = document.getElementById('task-text');
const agentsGrid = document.getElementById('agents-grid');
const systemLogs = document.getElementById('system-logs');
const systemStatus = document.getElementById('system-status');
const messagesContainer = document.getElementById('messages-container');
const clearMessagesBtn = document.getElementById('clear-messages');

// エージェントセクション管理
const agentSections = new Map();

// エージェントセクションを作成または取得
function getOrCreateAgentSection(agentName) {
  if (agentSections.has(agentName)) {
    return agentSections.get(agentName);
  }

  const section = document.createElement('section');
  section.className = `agent-section ${agentName}`;
  section.innerHTML = `
    <div class="section-header">
      <span class="section-title">${escapeHtml(agentName)}</span>
      <span class="section-status" id="status-${agentName}">starting</span>
    </div>
    <div class="section-logs" id="logs-${agentName}"></div>
  `;

  agentsGrid.appendChild(section);
  agentSections.set(agentName, {
    element: section,
    logsContainer: section.querySelector('.section-logs'),
    statusElement: section.querySelector('.section-status')
  });

  return agentSections.get(agentName);
}

// エージェントセクションの状態を更新
function updateAgentStatus(agentName, status) {
  const section = agentSections.get(agentName);
  if (section) {
    section.statusElement.textContent = status;
    section.statusElement.className = `section-status ${status}`;
  }
}

// ログを追加
function addLog(log) {
  const { agent, message, type } = log;

  // System/MessageBusログはシステムセクションへ
  if (agent === 'System' || agent === 'MessageBus') {
    addLogLine(systemLogs, message, type);
    if (message.includes('タスク実行開始')) {
      systemStatus.textContent = 'running';
      systemStatus.className = 'section-status working';
    } else if (message.includes('タスク完了')) {
      systemStatus.textContent = 'completed';
      systemStatus.className = 'section-status completed';
    }
    return;
  }

  // エージェントログは各セクションへ
  const section = getOrCreateAgentSection(agent);
  addLogLine(section.logsContainer, message, type);

  // 状態更新
  if (type === 'start') {
    updateAgentStatus(agent, 'working');
  } else if (type === 'end') {
    updateAgentStatus(agent, 'completed');
  } else if (type === 'error') {
    updateAgentStatus(agent, 'error');
  }
}

// ログ行を追加
function addLogLine(container, message, type) {
  const line = document.createElement('div');
  line.className = `log-line ${type || ''}`;
  line.textContent = message;
  container.appendChild(line);
  container.scrollTop = container.scrollHeight;
}

// メッセージを追加
function addMessage(msg) {
  const item = document.createElement('div');
  item.className = 'message-item';
  item.innerHTML = `
    <span class="message-from">${escapeHtml(msg.from)}</span>
    <span class="message-arrow">→</span>
    <span class="message-to">${escapeHtml(msg.to)}</span>
    <span class="message-type">${escapeHtml(msg.type)}</span>
  `;
  messagesContainer.appendChild(item);
  messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

// HTMLエスケープ
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// WebSocket接続
function connect() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${protocol}//${location.host}/ws`);

  ws.onopen = () => {
    connectionStatus.textContent = 'Connected';
    connectionStatus.className = 'status connected';
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  ws.onclose = () => {
    connectionStatus.textContent = 'Disconnected';
    connectionStatus.className = 'status disconnected';
    reconnectTimer = setTimeout(connect, 3000);
  };

  ws.onerror = () => ws.close();

  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    handleMessage(message);
  };
}

// メッセージ処理
function handleMessage(message) {
  switch (message.type) {
    case 'init':
      // 初期ログを表示
      (message.data.logs || []).forEach(log => addLog(log));
      // 初期メッセージを表示
      (message.data.status?.messages || []).forEach(msg => addMessage(msg));
      break;

    case 'log':
      addLog(message.data);
      break;

    case 'status':
      // エージェント状態を更新
      (message.data.agents || []).forEach(agent => {
        if (agentSections.has(agent.name)) {
          updateAgentStatus(agent.name, agent.status);
        }
      });
      break;

    case 'message':
      addMessage(message.data);
      break;
  }
}

// タスク送信
taskForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const task = taskText.value.trim();
  if (!task) return;

  // UIリセット
  agentsGrid.innerHTML = '';
  agentSections.clear();
  systemLogs.innerHTML = '';
  messagesContainer.innerHTML = '';
  systemStatus.textContent = 'starting';
  systemStatus.className = 'section-status working';

  const button = taskForm.querySelector('button');
  button.disabled = true;

  try {
    const res = await fetch('/api/task', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task })
    });

    if (res.ok) {
      taskText.value = '';
    } else {
      const error = await res.json();
      alert('Error: ' + error.error);
    }
  } catch (err) {
    alert('Error: ' + err.message);
  } finally {
    button.disabled = false;
  }
});

// メッセージクリア
clearMessagesBtn.addEventListener('click', () => {
  messagesContainer.innerHTML = '';
});

// 接続開始
connect();
