const TOOL_STAGES: Record<string, string> = {
  memory: '正在查记忆…',
  read: '正在看文件…',
  web_recall: '正在查资料…',
  bash: '正在执行命令…',
  write: '正在写文件…',
  edit: '正在改文件…',
  http_request: '正在查网页…',
  browser_fetch: '正在查网页…',
  browser_screenshot: '正在看网页…',
  delegate_acp: '正在委托处理…',
  propose_command: '正在处理…',
  ask_user: '正在等你回复…',
};
export function toolStageLabel(name: unknown): string {
  return TOOL_STAGES[typeof name === 'string' ? name : ''] ?? '正在处理…';
}
