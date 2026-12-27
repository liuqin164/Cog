import { readWriteToken, rejectWriteToken, saveWriteToken } from './token-store.js';

const slot = document.getElementById('view-tasks');
slot?.classList.add('tasks-root');
const LANG_KEY = 'cog-observatory-lang';
const storedLang = localStorage.getItem(LANG_KEY);
let uiLang = ['zh', 'ja', 'en'].includes(storedLang || '') ? storedLang : 'zh';
const T = (zh, ja, en) => uiLang === 'ja' ? ja : uiLang === 'en' ? en : zh;

let token = readWriteToken();
let tasks = [];
let approvals = [];
let loaded = false;
let busy = false;
let loadSeq = 0;
let lastPayload = '';
let loadError = '';
let actionError = '';
let notice = '';

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === 'text') node.textContent = String(value);
    else if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'disabled') node.disabled = Boolean(value);
    else node.setAttribute(key, String(value));
  }
  node.append(...children.filter((child) => child !== undefined && child !== null));
  return node;
}

function when(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return new Date(value).toISOString().replace('T', ' ').slice(0, 19);
}

function humanize(code) {
  const text = String(code ?? '');
  const base = text.split(':')[0];
  const known = {
    approval_expired: T('审批已过期，已失效（fail-closed）', '承認は期限切れで失効（fail-closed）', 'Approval expired and failed closed'),
    approval_denied: T('审批已被拒绝', '承認は拒否済み', 'Approval was denied'),
    approval_not_pending: T('审批已处理或已过期，不可重复操作', '承認は処理済みか期限切れのため再操作できません', 'Approval was already handled or expired'),
    approval_request_mismatch: T('审批字段校验不一致，已拒绝（fail-closed）', '承認リクエストの項目照合に失敗したため拒否（fail-closed）', 'Approval fields failed integrity check; rejected fail-closed'),
    approval_content_hidden: T('关键审批内容已被隐藏、缺失或截断，Web 禁止盲批；请转入可信终端确认完整请求', '重要な承認内容が隠蔽・欠落・切捨てされているため Web からの無確認承認は禁止です。信頼できるターミナルで完全なリクエストを確認してください', 'Critical approval content is hidden, missing, or truncated; blind approval is disabled in Web. Confirm the full request in a trusted terminal'),
    unknown_approval: T('找不到这条审批', '承認が見つかりません', 'Approval not found'),
    unknown_task: T('找不到这个任务', 'タスクが見つかりません', 'Task not found'),
    task_not_active: T('任务当前不在可取消的执行进程中', 'タスクは現在キャンセル可能な実行中ではありません', 'Task is not active in a cancellable process'),
    invalid_approval_decision: T('审批动作无效', '承認操作が無効です', 'Invalid approval action'),
    invalid_observatory_token: T('写入令牌无效', '書き込みトークンが無効です', 'Invalid write token'),
    observatory_write_token_unavailable: T('还没有观测台写入令牌', '観測台の書き込みトークンがありません', 'No observatory write token'),
    cross_origin_write_refused: T('跨源写入已拒绝', 'クロスオリジンの書き込みは拒否されました', 'Cross-origin write refused'),
    unsupported_media_type: T('请求头必须是 application/json', 'Content-Type は application/json である必要があります', 'Content-Type must be application/json'),
  };
  return known[base] ? `${known[base]}（${text}）` : text;
}

async function api(path, body) {
  const response = await fetch(`/observatory/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      accept: 'application/json',
      'x-observatory-token': token,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (rejectWriteToken(response)) {
      token = '';
      throw new Error(T('写入令牌已失效：重新配对或粘贴 observatory-token 的内容。', '書き込みトークンが無効です：再ペアリングするか observatory-token を貼り付けてください。', 'Write token is invalid: pair again or paste observatory-token.'));
    }
    throw new Error(String(payload.message || payload.error || `HTTP ${response.status}`));
  }
  return payload;
}

async function load() {
  if (!token) { render(); return; }
  const seq = ++loadSeq;
  try {
    const payload = await api('tasks');
    if (seq !== loadSeq) return;
    const nextTasks = Array.isArray(payload.tasks) ? payload.tasks : [];
    const nextApprovals = Array.isArray(payload.approvals) ? payload.approvals : [];
    const nextPayload = JSON.stringify({ tasks: nextTasks, approvals: nextApprovals });
    const hadLoadError = loadError !== '';
    loadError = '';
    if (loaded && nextPayload === lastPayload) {
      if (hadLoadError) render();
      return;
    }
    tasks = nextTasks;
    approvals = nextApprovals;
    lastPayload = nextPayload;
    loaded = true;
  } catch (cause) {
    if (seq !== loadSeq) return;
    loadError = humanize(cause instanceof Error ? cause.message : String(cause));
  }
  render();
}

async function act(label, path, body, success) {
  if (busy) return;
  busy = true;
  actionError = '';
  notice = '';
  try {
    const reply = await api(path, body);
    notice = success(reply);
  } catch (cause) {
    actionError = `${label}${T('失败：', '失敗：', ' failed: ')}${humanize(cause instanceof Error ? cause.message : String(cause))}`;
  } finally {
    busy = false;
  }
  await load();
  render();
}

function statusLabel(task) {
  if (task.cancelled) return T('已取消', 'キャンセル済み', 'Cancelled');
  if (task.status === 'running') return T('运行中', '実行中', 'Running');
  if (task.status === 'succeeded') return T('已完成', '完了', 'Succeeded');
  if (task.status === 'failed') return T('失败', '失敗', 'Failed');
  if (task.status === 'needs_review') return T('待复核', '要確認', 'Needs review');
  if (task.status === 'reviewed') return T('已复核', '確認済み', 'Reviewed');
  return task.status || 'unknown';
}

function verificationLabel(verification) {
  if (verification === 'verified') return T('已验证', '検証済み', 'Verified');
  if (verification === 'git_evidence') return T('宿主 git 证据', 'ホストの git 証拠', 'Host git evidence');
  if (verification === 'accepted') return T('已受理（无未验证声明）', '受理済み（未検証の主張なし）', 'Accepted (no unverified claims)');
  if (verification === 'unverified') return T('未验证自述', '未検証の自己申告', 'Unverified self-report');
  if (verification === 'verification_failed') return T('验证失败', '検証失敗', 'Verification failed');
  if (verification === 'host_rejected') return T('宿主拒绝', 'ホストが拒否', 'Host rejected');
  if (verification === 'timeout') return T('超时', 'タイムアウト', 'Timed out');
  if (verification === 'acp_exit') return T('ACP 异常退出', 'ACP 異常終了', 'ACP exited abnormally');
  if (verification === 'acp_error') return T('ACP 错误', 'ACP エラー', 'ACP error');
  if (verification === 'cancelled') return T('已取消', 'キャンセル済み', 'Cancelled');
  if (verification === 'needs_review') return T('待复核', '要確認', 'Needs review');
  if (verification === 'reviewed') return T('已复核', '確認済み', 'Reviewed');
  if (verification === 'failed') return T('执行失败', '実行失敗', 'Execution failed');
  return T('无结果', '結果なし', 'No result');
}

function approvalStatusLabel(status) {
  if (status === 'pending') return T('待审批', '承認待ち', 'Pending');
  if (status === 'approved') return T('已批准', '承認済み', 'Approved');
  if (status === 'consumed') return T('已使用', '使用済み', 'Consumed');
  if (status === 'denied') return T('已拒绝', '拒否済み', 'Denied');
  if (status === 'expired') return T('已过期', '期限切れ', 'Expired');
  return status || 'unknown';
}

function tokenRow() {
  const input = el('input', {
    type: 'text',
    placeholder: T('8 位配对码或 observatory-token', '8桁のペアリングコードまたは observatory-token', '8-digit pairing code or observatory-token'),
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': T('写入令牌', '書き込みトークン', 'Write token'),
  });
  const submit = async () => {
    const value = input.value.trim();
    if (!value) return;
    if (/^[0-9a-f]{8}$/u.test(value)) {
      try {
        const response = await fetch('/observatory/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: value }) });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || typeof payload.token !== 'string') throw new Error(payload.message || payload.error || `HTTP ${response.status}`);
        token = payload.token;
      } catch (cause) {
        actionError = `${T('配对失败：', 'ペアリング失敗：', 'Pairing failed: ')}${humanize(cause instanceof Error ? cause.message : String(cause))}`;
        render();
        return;
      }
    } else { token = value; }
    saveWriteToken(token);
    actionError = '';
    render();
    void load();
  };
  return el('div', { class: 'tasks-token' }, [
    input,
    el('button', { type: 'button', text: T('配对或保存令牌', 'ペアリングまたは保存', 'Pair or save token'), onclick: () => { void submit(); } }),
    el('p', {
      class: 'tasks-token-help',
      text: T(
        `配对码：在终端运行 cogmem pair 生成（一次性）；也可以粘贴 ${(window.__COGMEM_COMPANION__ || {}).tokenPath || '<dataDir>/observatory-token'} 的内容。`,
        `ペアリングコード：ターミナルで cogmem pair を実行（1回限り）；${(window.__COGMEM_COMPANION__ || {}).tokenPath || '<dataDir>/observatory-token'} の内容も貼り付けできます。`,
        `Pairing code: run cogmem pair in a terminal (single use); you can also paste ${(window.__COGMEM_COMPANION__ || {}).tokenPath || '<dataDir>/observatory-token'}.`,
      ),
    }),
  ]);
}

function approvalEnvelope(a) {
  const rows = [
    [T('来源', '出所', 'Source'), `ACP · ${a.agent || '—'}`],
    [T('动作', '操作', 'Actions'), (a.actions || []).join(', ') || T('无', 'なし', 'none')],
    [T('记忆注入', '記憶注入', 'Memory injection'), a.memoryInjection || T('无效/缺失', '無効/欠落', 'invalid/missing')],
    [T('工作区', '作業空間', 'Workspace'), a.workspace || '—'],
    [T('目标', '目標', 'Goal'), a.goal || '—'],
    [T('围栏', 'フェンス', 'Fences'), (a.fences || []).length > 0 ? a.fences.join('\n') : T('无', 'なし', 'none')],
    [T('验证命令', '検証コマンド', 'Verify command'), a.verifyCommand || T('无', 'なし', 'none')],
    [T('结果格式', '結果形式', 'Result format'), a.resultFormat || T('未指定', '未指定', 'not specified')],
    [T('截止时间', '期限', 'Deadline'), a.deadlineAt || T('未指定（无）', '未指定（なし）', 'not specified (none)')],
    [T('允许权限请求', '権限リクエスト許可', 'Permissions allowed'), a.allowPermissions ? T('是', 'はい', 'yes') : T('否', 'いいえ', 'no')],
  ];
  return el('dl', { class: 'task-envelope' }, rows.flatMap(([label, value]) => [el('dt', { text: label }), el('dd', { text: value })]));
}

function approvalCard(a) {
  const pending = a.status === 'pending';
  const tampered = a.integrity !== 'ok';
  const hiddenFieldNames = Array.isArray(a.hiddenFields) ? a.hiddenFields : ['envelope'];
  const hiddenFields = hiddenFieldNames.filter((field) => typeof field === 'string' && ['agent', 'task', 'goal', 'fences', 'workdir', 'actions', 'verifyCommand', 'allowPermissions', 'memoryInjection', 'resultFormat', 'deadlineAt'].includes(field));
  const hidden = hiddenFieldNames.length > 0;
  const hiddenFieldText = hiddenFields.length > 0 ? hiddenFields.join(', ') : T('未知字段', '不明なフィールド', 'unknown field');
  const body = [
    el('div', { class: 'task-head' }, [
      el('strong', { text: a.taskPreview || a.id }),
      el('span', { class: `task-badge approval-${a.status}`, text: approvalStatusLabel(a.status) }),
    ]),
    el('p', { class: 'task-meta', text: `${a.id} · ${T('请求人', '依頼者', 'Requested by')} ${a.requestedBy || '—'} · ${T('到期', '期限', 'Expires')} ${when(a.expiresAt)}` }),
    el('div', { class: 'task-scope' }, [
      el('div', { class: 'task-scope-label', text: T('任务（完整，安全脱敏后）', 'タスク（完全・安全マスク後）', 'Task (full, after safe redaction)') }),
      el('p', { class: 'task-scope-text', text: a.task || '—' }),
    ]),
    approvalEnvelope(a),
  ];
  if (tampered) body.push(el('p', { class: 'task-warn', text: T('审批记录字段校验不一致，已失效（fail-closed）：不可批准或拒绝。', '承認レコードの項目照合に失敗したため失効（fail-closed）：承認・拒否できません。', 'Approval fields failed integrity check; failed closed and cannot be approved or denied.') }));
  if (hidden) body.push(el('p', { class: 'task-warn', text: T(`关键审批内容已被隐藏、缺失或截断（${hiddenFields.join(', ')}）；Web 已禁用批准，不能盲批。请转入可信终端确认完整请求：/approvals acp approve ${a.id}，或先拒绝。`, `重要な承認内容が隠蔽・欠落・切捨てされています（${hiddenFields.join(', ')}）。Web からの承認は無効化されています。信頼できるターミナルで /approvals acp approve ${a.id} を確認するか、拒否してください。`, `Critical approval content is hidden, missing, or truncated (${hiddenFields.join(', ')}); blind approval is disabled in Web. Confirm the full request in a trusted terminal via /approvals acp approve ${a.id}, or deny.`) }));
  if (pending) {
    body.push(el('div', { class: 'task-actions' }, [
      el('button', {
        type: 'button',
        class: 'primary',
        disabled: tampered || hidden || busy,
        text: T('批准', '承認', 'Approve'),
        onclick: () => {
          void act(T('批准', '承認', 'Approve'), 'tasks/approval', { id: a.id, decision: 'approve', requestHash: a.requestHash }, () => T(`已批准 ${a.id}。让模型带 approvalId 按原参数重试；一次性，过期或使用后失效。`, `${a.id} を承認しました。モデルは approvalId を付けて同じ引数で再試行してください。1回限り・期限切れで無効。`, `Approved ${a.id}. Retry with the same arguments and approvalId; single use, expires.`));
        },
      }),
      el('button', {
        type: 'button',
        class: 'danger',
        disabled: tampered || busy,
        text: T('拒绝', '拒否', 'Deny'),
        onclick: () => {
          void act(T('拒绝', '拒否', 'Deny'), 'tasks/approval', { id: a.id, decision: 'deny', requestHash: a.requestHash }, () => T(`已拒绝 ${a.id}。`, `${a.id} を拒否しました。`, `Denied ${a.id}.`));
        },
      }),
    ]));
  }
  return el('article', { class: 'task-card approval-card' }, body);
}

function resultBox(task) {
  const result = task.result;
  if (!result) return null;
  const host = result.hostEvidence || null;
  const hostVerify = host && host.verify && typeof host.verify === 'object' ? host.verify : null;
  const hostGitRecord = host && host.git && typeof host.git === 'object' ? host.git : null;
  const hostGit = hostGitRecord && hostGitRecord.ok === true ? hostGitRecord : null;
  const verifyPassed = hostVerify && hostVerify.ok === true && hostVerify.exit === 0 ? hostVerify : null;
  const exitText = hostVerify ? (hostVerify.exit === null ? T('超时/无退出码', 'タイムアウト/終了コードなし', 'timeout/no exit code') : String(hostVerify.exit)) : '—';
  const reasonClass = ['timeout', 'acp_exit', 'acp_error', 'cancelled', 'host_rejected', 'needs_review', 'reviewed', 'failed'].includes(result.verification);
  const verificationMethod = hostVerify
    ? `${T('宿主验证命令', 'ホスト検証コマンド', 'Host verify command')} · ${hostVerify.command} · ${T('退出码', '終了コード', 'exit code')} ${exitText}`
    : hostGit && hostGit.changed
      ? T('宿主 git 证据（结构化记录）', 'ホストの git 証拠（構造化レコード）', 'Host git evidence (structured record)')
      : result.verification === 'verification_failed'
        ? T('宿主验证失败（未记录结构化验证详情）', 'ホスト検証の失敗（構造化詳細なし）', 'Host verification failed (no structured detail)')
        : reasonClass
          ? T('按 reason 分类（未运行宿主验证命令）', '理由で分類（ホスト検証コマンド未実行）', 'Classified by reason (no host verify command run)')
          : T('无宿主结构化验证记录（仅按自述分类）', 'ホストの構造化検証レコードなし（自己申告分類のみ）', 'No structured host verification record (self-report class only)');
  const box = [el('div', { class: 'task-result-head' }, [
    el('span', { class: `task-badge result-${result.verification}`, text: verificationLabel(result.verification) }),
    el('span', { class: 'task-meta', text: `${T('来源', '出所', 'Source')}: ACP · ${task.agent || '—'}` }),
    el('span', { class: 'task-meta', text: `${T('验证方式', '検証方式', 'Verification')}: ${verificationMethod}` }),
  ])];
  if (result.verification === 'unverified') box.push(el('p', { class: 'task-warn', text: T('未验证自述：以下内容来自 ACP 智能体，缺少宿主可核验证据，不代表宿主已核验事实。', '未検証の自己申告：以下は ACP エージェントの申告であり、ホストの検証可能な証拠がなく、ホスト確認済みの事実ではありません。', 'Unverified self-report: the text below comes from the ACP agent without host-verifiable evidence; it is not a host-verified fact.') }));
  if (result.verification === 'verified' && verifyPassed) box.push(el('p', { class: 'task-ok', text: T(`宿主验证通过（结构化记录）：命令 ${verifyPassed.command}，退出码 ${exitText}。`, `ホスト検証に成功（構造化レコード）：コマンド ${verifyPassed.command}、終了コード ${exitText}。`, `Host verification passed (structured record): command ${verifyPassed.command}, exit code ${exitText}.`) }));
  if (result.verification === 'git_evidence' && hostGit) box.push(el('p', { class: 'task-meta', text: T('宿主记录到工作区 git 改动（结构化记录）；仅证明工作区变化，不验证自述中的测试或其他声明。', 'ホストが作業空間の git 変更を記録しました（構造化レコード）。作業空間の変化のみを示し、自己申告内のテスト等は検証しません。', 'Host recorded workspace git changes (structured record); only proves workspace changes, not claims in the self-report.') }));
  if (result.verification === 'accepted') box.push(el('p', { class: 'task-meta', text: T('按 #628 分类受理：未发现未验证声明；无宿主结构化验证记录（没有退出码为 0 的宿主验证命令，也没有结构化 git 证据），不代表宿主已核验事实。', '#628 分類で受理：未検証の主張はありませんが、ホストの構造化検証レコード（終了コード 0 の検証コマンドや構造化 git 証拠）はなく、ホスト確認済みの事実ではありません。', 'Accepted under #628 classification: no unverified claims found; there is no structured host verification record (no host verify command with exit 0 and no structured git evidence), so this is not a host-verified fact.') }));
  if (result.verification === 'verification_failed') {
    const failureText = task.status === 'reviewed'
      ? (hostVerify ? T(`宿主验证失败：命令 ${hostVerify.command}，退出码 ${exitText}，ok=false；该任务已复核（历史验证记录保留，不构成通过结论）。`, `ホスト検証の失敗：コマンド ${hostVerify.command}、終了コード ${exitText}、ok=false。このタスクは確認済みです（履歴は保持され、合格扱いではありません）。`, `Host verification failed: command ${hostVerify.command}, exit code ${exitText}, ok=false; this task was reviewed (history retained, not a pass).`) : T(`宿主验证失败（reason=${task.reason || 'verification_failed'}；未记录结构化验证详情）；该任务已复核。`, `ホスト検証の失敗（reason=${task.reason || 'verification_failed'}；構造化詳細なし）。このタスクは確認済みです。`, `Host verification failed (reason=${task.reason || 'verification_failed'}; no structured details recorded); this task was reviewed.`))
      : (hostVerify ? T(`宿主验证失败：命令 ${hostVerify.command}，退出码 ${exitText}，ok=false；结果待复核，不构成通过结论。`, `ホスト検証の失敗：コマンド ${hostVerify.command}、終了コード ${exitText}、ok=false。要確認であり、合格扱いではありません。`, `Host verification failed: command ${hostVerify.command}, exit code ${exitText}, ok=false; needs review and is not a pass.`) : T(`宿主验证失败（reason=${task.reason || 'verification_failed'}；未记录结构化验证详情）；结果待复核。`, `ホスト検証の失敗（reason=${task.reason || 'verification_failed'}；構造化詳細なし）。要確認です。`, `Host verification failed (reason=${task.reason || 'verification_failed'}; no structured details recorded); needs review.`));
    box.push(el('p', { class: 'task-warn', text: failureText }));
  }
  if (result.verification === 'reviewed') box.push(el('p', { class: 'task-meta', text: T(`该任务已复核（reason=${task.reason || '—'}）；保留历史记录，不构成通过结论。`, `このタスクは確認済みです（reason=${task.reason || '—'}）。履歴を保持します。`, `This task was reviewed (reason=${task.reason || '—'}); history retained and not a pass.`) }));
  if (result.verification === 'host_rejected') box.push(el('p', { class: 'task-warn', text: T(`宿主拒绝该任务或结果（reason=${task.reason || '—'}）。`, `ホストがこのタスクまたは結果を拒否しました（reason=${task.reason || '—'}）。`, `Host rejected this task or result (reason=${task.reason || '—'}).`) }));
  if (result.verification === 'timeout') box.push(el('p', { class: 'task-warn', text: T(`任务超时（reason=${task.reason || 'acp_timeout'}）；请检查后重试或重新发起。`, `タスクがタイムアウトしました（reason=${task.reason || 'acp_timeout'}）。確認して再試行してください。`, `Task timed out (reason=${task.reason || 'acp_timeout'}); check and retry.`) }));
  if (result.verification === 'acp_exit') box.push(el('p', { class: 'task-warn', text: T(`ACP 智能体异常退出（reason=${task.reason || '—'}）；请检查 stderr 或执行环境。`, `ACP エージェントが異常終了しました（reason=${task.reason || '—'}）。stderr または実行環境を確認してください。`, `ACP agent exited abnormally (reason=${task.reason || '—'}); check stderr or the execution environment.`) }));
  if (result.verification === 'acp_error') box.push(el('p', { class: 'task-warn', text: T(`ACP 执行错误（reason=${task.reason || '—'}）；请检查 ACP 智能体或协议输出。`, `ACP 実行エラー（reason=${task.reason || '—'}）。ACP エージェントまたはプロトコル出力を確認してください。`, `ACP execution error (reason=${task.reason || '—'}); check the ACP agent or protocol output.`) }));
  if (result.verification === 'cancelled') box.push(el('p', { class: 'task-warn', text: T(`任务已取消（reason=acp_cancelled）${task.partialWrite ? '；工作区可能存在部分写入，请复核。' : '。'}`, `タスクはキャンセルされました（reason=acp_cancelled）${task.partialWrite ? '。作業空間に部分書き込みの可能性があるため確認してください。' : '。'}`, `Task cancelled (reason=acp_cancelled)${task.partialWrite ? '; the workspace may contain partial writes, review it.' : '.'}`) }));
  if (result.verification === 'needs_review') box.push(el('p', { class: 'task-warn', text: T(`任务待人工复核（reason=${task.reason || '—'}）；请检查工作区与证据。`, `タスクは要確認です（reason=${task.reason || '—'}）。作業空間と証拠を確認してください。`, `Task needs manual review (reason=${task.reason || '—'}); inspect the workspace and evidence.`) }));
  if (result.verification === 'failed') box.push(el('p', { class: 'task-warn', text: T(`任务执行失败（reason=${task.reason || '—'}）；请查看执行输出与原因。`, `タスクの実行に失敗しました（reason=${task.reason || '—'}）。実行出力と理由を確認してください。`, `Task execution failed (reason=${task.reason || '—'}); review the output and reason.`) }));
  if (hostVerify || hostGitRecord) {
    const lines = [];
    if (hostVerify) lines.push(`${T('宿主验证命令', 'ホスト検証コマンド', 'Host verify command')}: ${hostVerify.command} · ${T('退出码', '終了コード', 'exit code')}: ${exitText} · ok=${hostVerify.ok ? 'true' : 'false'}`, ...(hostVerify.output ? [`output:\n${hostVerify.output}`] : []));
    if (hostGitRecord) lines.push(`git changed: ${hostGitRecord.changed ? 'true' : 'false'} · head: ${hostGitRecord.head || '—'} · baseline: ${hostGitRecord.baselineHead ?? '—'}`, `git status:\n${hostGitRecord.status || '(empty)'}`, `git diff --stat:\n${hostGitRecord.diffStat || '(empty)'}`);
    box.push(el('div', { class: 'task-host-evidence' }, [el('strong', { text: T('宿主结构化验证记录', 'ホストの構造化検証レコード', 'Structured host verification record') }), ...lines.map((line) => el('code', { text: line }))]));
  }
  box.push(el('p', { class: 'task-meta', text: T('执行输出（ACP 自述原文；其中的 marker 不作为宿主结论）', '実行出力（ACP 自己申告の原文；内部マーカーはホスト結論ではありません）', 'Execution output (ACP self-report text; markers inside are not host conclusions)') }));
  box.push(el('pre', { class: 'task-result-text', text: result.text || '' }));
  return el('div', { class: `task-result ${result.verification}` }, box);
}

function taskCard(task) {
  const body = [
    el('div', { class: 'task-head' }, [
      el('strong', { text: task.taskPreview || task.id }),
      el('span', { class: `task-badge status-${task.cancelled ? 'cancelled' : task.status}`, text: statusLabel(task) }),
    ]),
    el('p', { class: 'task-meta', text: `${task.id} · ${T('来源', '出所', 'Source')} ACP · ${task.agent || '—'} · ${T('动作', '操作', 'Actions')} ${(task.actions || []).join(', ') || T('无', 'なし', 'none')} · ${T('记忆注入', '記憶注入', 'Memory injection')} ${task.memoryInjection || T('无效/缺失', '無効/欠落', 'invalid/missing')}` }),
    el('p', { class: 'task-meta', text: `${T('开始', '開始', 'Started')} ${when(task.startedAt)} · ${task.finishedAt ? `${T('结束', '終了', 'Finished')} ${when(task.finishedAt)}` : `${T('更新', '更新', 'Updated')} ${when(task.updatedAt)}`} · ${T('截止', '期限', 'Deadline')} ${task.deadlineAt || T('未指定（无）', '未指定（なし）', 'not specified (none)')}` }),
    el('p', { class: 'task-meta', text: `${T('工作区', '作業空間', 'Workspace')}: ${task.workspace || '—'}` }),
    el('p', { class: 'task-meta', text: `${T('验证命令（配置）', '検証コマンド（設定）', 'Verify command (configured)')}: ${task.verifyCommand || T('无', 'なし', 'none')} · ${T('结果格式', '結果形式', 'Result format')}: ${task.resultFormat || T('未指定', '未指定', 'not specified')} · ${T('允许权限请求', '権限リクエスト許可', 'Permissions allowed')}: ${task.allowPermissions ? T('是', 'はい', 'yes') : T('否', 'いいえ', 'no')}` }),
  ];
  if (task.goal) body.push(el('p', { class: 'task-meta', text: `${T('目标', '目標', 'Goal')}: ${task.goal}` }));
  if ((task.fences || []).length > 0) body.push(el('p', { class: 'task-meta', text: `${T('围栏', 'フェンス', 'Fences')}: ${task.fences.join(' / ')}` }));
  if (task.reason && !task.cancelled) body.push(el('p', { class: 'task-meta', text: `${T('原因', '理由', 'Reason')}: ${task.reason}` }));
  if (task.partialWrite) body.push(el('p', { class: 'task-warn', text: T('部分写入：工作区可能留有改动（partialWrite），不会自动重放。', '部分書き込み：作業空間に変更が残っている可能性があります（partialWrite）。自動再実行はしません。', 'Partial write: the workspace may contain changes (partialWrite); no automatic replay.') }));
  if (task.status === 'running') {
    body.push(el('div', { class: 'task-actions' }, [
      el('span', { class: 'task-meta', text: T('任务进行中，可取消。', '実行中です。キャンセルできます。', 'Task is running and cancellable.') }),
      el('button', {
        type: 'button',
        class: 'danger',
        disabled: busy,
        text: T('取消任务', 'キャンセル', 'Cancel task'),
        onclick: () => {
          void act(T('取消', 'キャンセル', 'Cancel'), 'tasks/cancel', { id: task.id }, (reply) => reply.alreadyFinished ? T(`任务 ${task.id} 已结束，未重复取消。`, `タスク ${task.id} は既に終了しており、重複キャンセルはしませんでした。`, `Task ${task.id} already finished; not cancelled again.`) : T(`已请求取消 ${task.id}，等待执行器收尾。`, `${task.id} のキャンセルを要求しました。終了を待っています。`, `Cancel requested for ${task.id}; waiting for executor to settle.`));
        },
      }),
    ]));
  }
  if (task.status === 'needs_review') body.push(el('p', { class: 'task-warn', text: T(`需要人工核对：检查工作区 git status/diff；终端可运行 /approvals acp reviewed ${task.id}。不会自动重放。`, `要確認：作業空間の git status/diff を確認してください。ターミナルで /approvals acp reviewed ${task.id} を実行できます。自動再実行はしません。`, `Needs manual review: inspect git status/diff in the workspace; run /approvals acp reviewed ${task.id} in a terminal. No automatic replay.`) }));
  const result = resultBox(task);
  if (result) body.push(result);
  return el('article', { class: 'task-card' }, body);
}

function section(title, children) {
  return el('section', { class: 'tasks-section' }, [el('h3', { text: title }), ...children]);
}

function render() {
  if (!slot) return;
  const stored = readWriteToken();
  if (stored !== token) { token = stored; if (!token) { tasks = []; approvals = []; loaded = false; } }
  slot.innerHTML = '';
  slot.append(el('header', { class: 'tasks-header' }, [
    el('h2', { text: T('任务', 'タスク', 'Tasks') }),
    el('p', { text: T('看任务进展、处理审批、取消任务、核对结果与历史；与观测台共用同一写令牌与写守卫。', 'タスクの進捗・承認・キャンセル・結果・履歴を確認します。観測台と同じ書き込みトークンとガードを共有します。', 'Watch progress, handle approvals, cancel tasks, and review results and history; shares the observatory write token and guards.') }),
  ]));
  if (!token) {
    slot.append(tokenRow());
    if (actionError) slot.append(el('p', { class: 'tasks-error', role: 'alert', text: actionError }));
    slot.append(el('p', { class: 'task-empty', text: T('保存写入令牌后查看任务与审批。', '書き込みトークンを保存するとタスクと承認を表示します。', 'Save a write token to view tasks and approvals.') }));
    return;
  }
  if (actionError) slot.append(el('p', { class: 'tasks-error', role: 'alert', text: actionError }));
  if (notice) slot.append(el('p', { class: 'tasks-notice', role: 'status', text: notice }));
  if (loadError) slot.append(el('p', { class: 'tasks-error', role: 'alert', text: loadError }));
  if (!loaded && !loadError) slot.append(el('p', { class: 'task-empty', text: T('加载中…', '読み込み中…', 'Loading…') }));
  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  slot.append(section(T(`待审批（${pendingApprovals.length}）`, `承認待ち（${pendingApprovals.length}）`, `Pending approvals (${pendingApprovals.length})`), pendingApprovals.length === 0
    ? [el('p', { class: 'task-empty', text: T('没有待审批请求。', '承認待ちのリクエストはありません。', 'No pending approval requests.') })]
    : pendingApprovals.map(approvalCard)));
  const active = tasks.filter((task) => task.status === 'running');
  const history = tasks.filter((task) => task.status !== 'running');
  const taskNodes = [];
  if (tasks.length === 0) taskNodes.push(el('p', { class: 'task-empty', text: T('还没有任务记录。', 'タスク記録はまだありません。', 'No task records yet.') }));
  if (active.length > 0) taskNodes.push(el('h4', { text: T(`进行中（${active.length}）`, `実行中（${active.length}）`, `Running (${active.length})`) }), ...active.map(taskCard));
  if (history.length > 0) taskNodes.push(el('h4', { text: T(`历史（${history.length}）`, `履歴（${history.length}）`, `History (${history.length})`) }), ...history.map(taskCard));
  slot.append(section(T('任务', 'タスク', 'Tasks'), taskNodes));
  slot.append(section(T(`审批记录（${approvals.length}）`, `承認履歴（${approvals.length}）`, `Approval history (${approvals.length})`), approvals.length === 0
    ? [el('p', { class: 'task-empty', text: T('没有审批记录。', '承認履歴はありません。', 'No approval records.') })]
    : approvals.map((a) => el('div', { class: 'approval-row' }, [
      el('span', { class: `task-badge approval-${a.status}`, text: approvalStatusLabel(a.status) }),
      el('span', { class: 'approval-row-text', text: `${a.id} · ${a.taskPreview || '—'}${a.integrity !== 'ok' ? ` · ${T('字段校验不一致（fail-closed）', '項目照合不一致（fail-closed）', 'integrity mismatch (fail-closed)')}` : ''}${a.reason ? ` · ${a.reason}` : ''} · ${when(a.expiresAt)}` }),
    ]))));
}

document.addEventListener('observatory-language', (event) => { uiLang = ['zh', 'ja', 'en'].includes(event.detail) ? event.detail : 'zh'; render(); });
document.addEventListener('observatory-token', () => {
  const stored = readWriteToken();
  if (stored === token) return;
  token = stored;
  if (token) void load(); else render();
});
document.addEventListener('observatory-view', (event) => {
  if (event.detail !== 'tasks') return;
  token = readWriteToken();
  render();
  if (token) void load();
});
render();
if (token) void load();
setInterval(() => {
  if (document.hidden || !slot?.classList.contains('on') || busy) return;
  const stored = readWriteToken();
  if (stored !== token) { token = stored; render(); }
  if (token) void load();
}, 3_000);
