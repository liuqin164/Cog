import { boxGlyphs, cellWidth, compactNumber, fitRow, formatWakeAt, makeFrame, padTo, seg, truncate, type Frame, type RenderEnv, type Row } from './frame.ts';
import { flattenEntry, formatDuration, LIFECYCLE_WORD, TuiView, type TranscriptEntry } from './view.ts';
import type { LineEditor } from './editor.ts';
import { overlayRows, paletteRows } from './commands.ts';
export const MIN_WIDTH = 60;
export const MIN_HEIGHT = 16;
export const MAX_INPUT_LINES = 8;
export interface TuiSize {
  width: number;
  height: number;
}
export class TranscriptCache {
  private rows = new Map<string, Row[]>();
  private heights = new Map<string, number>();
  private signatures = new Map<string, number>();
  private entryById = new Map<string, TranscriptEntry>();
  private order: string[] = [];
  private prefix: number[] = [0];
  private cachedWidth = -1;
  private env: RenderEnv;
  constructor(env: RenderEnv) {
    this.env = env;
  }
  setEnv(env: RenderEnv): void {
    if (env.color === this.env.color && env.unicode === this.env.unicode) return;
    this.env = env;
    this.clear();
  }
  clear(): void {
    this.rows.clear();
    this.heights.clear();
    this.signatures.clear();
    this.entryById.clear();
    this.order = [];
    this.prefix = [0];
    this.cachedWidth = -1;
  }
  sync(entries: TranscriptEntry[], width: number, dirty?: Set<string>): void {
    if (width !== this.cachedWidth) {
      this.rows.clear();
      this.heights.clear();
      this.signatures.clear();
      this.entryById.clear();
      this.order = [];
      this.prefix = [0];
      this.cachedWidth = width;
    }
    const count = entries.length;
    const previous = this.order.length;
    const appendOnly = count >= previous && (previous === 0 || (count > 0 && entries[previous - 1].id === this.order[previous - 1]));
    let changed = false;
    if (appendOnly && count >= previous) {
      for (let index = previous; index < count; index += 1) {
        this.build(entries[index], width);
        this.order.push(entries[index].id);
        this.prefix.push((this.prefix[this.prefix.length - 1] ?? 0) + (this.heights.get(entries[index].id) ?? 0));
      }
      for (const id of dirty ?? []) {
        const entry = this.entryById.get(id);
        if (!entry || !this.rows.has(id)) continue;
        if (this.signatures.get(id) === signatureOf(entry)) continue;
        this.build(entry, width);
        changed = true;
      }
    } else {
      this.entryById.clear();
      this.order = [];
      this.prefix = [0];
      let total = 0;
      for (const entry of entries) {
        this.build(entry, width);
        this.order.push(entry.id);
        total += this.heights.get(entry.id) ?? 0;
        this.prefix.push(total);
      }
      changed = false;
    }
    if (changed) this.rebuildPrefix();
    dirty?.clear();
  }
  private build(entry: TranscriptEntry, width: number): void {
    const built = flattenEntry(entry, width, this.env);
    this.rows.set(entry.id, built);
    this.heights.set(entry.id, built.length);
    this.signatures.set(entry.id, signatureOf(entry));
    this.entryById.set(entry.id, entry);
  }
  private rebuildPrefix(): void {
    this.prefix = [0];
    let total = 0;
    for (const id of this.order) {
      total += this.heights.get(id) ?? 0;
      this.prefix.push(total);
    }
  }
  totalRows(): number {
    return this.prefix[this.prefix.length - 1] ?? 0;
  }
  slice(entries: TranscriptEntry[], top: number, count: number): Row[] {
    if (count <= 0) return [];
    const start = Math.max(0, Math.min(top, Math.max(0, this.totalRows())));
    const out: Row[] = [];
    let index = this.entryIndexAt(start);
    let offset = this.prefix[index] ?? 0;
    for (; index < entries.length && out.length < count; index += 1) {
      const id = entries[index].id;
      const height = this.heights.get(id) ?? 0;
      if (offset + height <= start) {
        offset += height;
        continue;
      }
      const rows = this.rows.get(id) ?? [];
      for (let local = Math.max(0, start - offset); local < rows.length && out.length < count; local += 1) out.push(rows[local]);
      offset += height;
    }
    while (out.length < count) out.push([]);
    return out;
  }
  private entryIndexAt(row: number): number {
    let low = 0;
    let high = this.prefix.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((this.prefix[middle] ?? 0) <= row) low = middle;
      else high = middle - 1;
    }
    return low;
  }
}
function signatureOf(entry: TranscriptEntry): number {
  if (entry.kind === 'tool') return 1_000_000_000 + entry.block.output.length * 4 + (entry.block.expanded ? 2 : 0) + (entry.block.status === 'error' ? 1 : 0);
  if (entry.kind === 'proposal') return 2_000_000_000 + (entry.proposal.resultText?.length ?? 0) * 4 + entry.proposal.status.length;
  return entry.text.length;
}
export function paletteQueryOf(editor: LineEditor): string | undefined {
  if (!editor.text.startsWith('/')) return undefined;
  if (/[\s]/u.test(editor.text)) return undefined;
  return editor.text;
}
export function renderTui(view: TuiView, editor: LineEditor, size: TuiSize, env: RenderEnv, cache?: TranscriptCache): Frame {
  const { width, height } = size;
  if (width < MIN_WIDTH || height < MIN_HEIGHT) return renderSmall(view, editor, size, env);
  const activeCache = cache ?? new TranscriptCache(env);
  activeCache.setEnv(env);
  activeCache.sync(view.entries, width, view.dirty);
  const inputRows = editor.displayRows(Math.max(1, width - 4));
  const contentLines = Math.max(1, Math.min(MAX_INPUT_LINES, inputRows.length));
  const inputHeight = view.credential ? 3 : contentLines + 2;
  const queueRows = view.queued.length > 0 ? 1 : 0;
  const failedRows = (view.status.failedInbound ?? 0) > 0 ? 1 : 0;
  const extraRows = queueRows + failedRows;
  const workRows = view.work.active ? 1 : 0;
  const transcriptHeight = Math.max(1, height - 2 - extraRows - inputHeight);
  const contentHeight = Math.max(1, transcriptHeight - workRows);
  const rows: Row[] = [];
  rows.push(statusRow(view, width, env));
  const paletteQuery = paletteQueryOf(editor);
  if (view.credential) {
    const credential = credentialScreen(view, width, transcriptHeight, env);
    for (let index = 0; index < transcriptHeight; index += 1) rows.push(credential[index] ?? []);
  } else if (paletteQuery !== undefined) {
    const palette = paletteRows(view, paletteQuery, Math.max(1, width - 2), env, view.paletteIndex);
    for (let index = 0; index < transcriptHeight; index += 1) rows.push(palette[index] ?? []);
  } else if (view.overlay) {
    const overlay = overlayRows(view, Math.max(1, width - 2), env);
    for (let index = 0; index < transcriptHeight; index += 1) rows.push(overlay[index] ?? []);
  } else if (view.lifecycle === 'DREAMING') {
    const sleep = sleepScreen(view, width, transcriptHeight, env);
    for (let index = 0; index < transcriptHeight; index += 1) rows.push(sleep.rows[index] ?? []);
  } else {
    const total = activeCache.totalRows();
    const top = total <= contentHeight
      ? 0
      : view.follow
        ? Math.max(0, total - contentHeight)
        : Math.max(0, total - contentHeight - view.scrollTop);
    rows.push(...activeCache.slice(view.entries, top, contentHeight));
    for (let index = 0; index < workRows; index += 1) rows.push(workRow(view, width, env));
  }
  if (failedRows > 0) rows.push(failedRow(view, width));
  if (queueRows > 0) rows.push(queueRow(view, width));
  rows.push(...(view.credential ? credentialBox(view.credential, width, env) : inputBox(editor, width, contentLines, inputRows, env)));
  rows.push(footerRow(view, width, env));
  return makeFrame(width, height, rows);
}
function credentialScreen(view: TuiView, width: number, height: number, env: RenderEnv): Row[] {
  const credential = view.credential!;
  const lines = [
    `保密输入 · ${credential.service}`,
    '接下来的输入不会进入对话与账本，模型看不到。',
    credential.purpose,
    '',
    `[${credential.index + 1}/${credential.total}] ${credential.prompt}`,
    ...(credential.error ? [credential.error] : []),
    '',
    'Enter 确认 · Esc 取消（任一步取消都不保存）',
  ];
  const rows: Row[] = [];
  for (let index = 0; index < Math.min(height, lines.length); index += 1) {
    rows.push([seg(truncate(lines[index], Math.max(1, width - 2)), index === 0 ? 'accent' : index === 1 ? 'warn' : 'dim')]);
  }
  return rows;
}
function credentialBox(credential: NonNullable<TuiView['credential']>, width: number, env: RenderEnv): Row[] {
  const g = boxGlyphs(env);
  const inner = Math.max(1, width - 2);
  const shown = credential.secret ? '' : credential.value;
  const body = padTo(`${credential.prompt} ${shown}`, inner);
  const v = g.v;
  return [
    [seg(`${g.tl}${g.h.repeat(inner)}${g.tr}`, 'border')],
    [seg(v, 'border'), seg(body, 'plain'), seg(v, 'border')],
    [seg(`${g.bl}${g.h.repeat(inner)}${g.br}`, 'border')],
  ];
}
function renderSmall(view: TuiView, editor: LineEditor, size: TuiSize, env: RenderEnv): Frame {
  const { width, height } = size;
  const rows: Row[] = [];
  rows.push([seg(truncate(`${view.status.name} · ${LIFECYCLE_WORD[view.lifecycle]}`, width), 'bold')]);
  const cache = new TranscriptCache(env);
  const recent = view.entries.slice(-3);
  cache.sync(recent, Math.max(1, width), view.dirty);
  const budget = Math.max(1, height - 5);
  rows.push(...cache.slice(recent, Math.max(0, cache.totalRows() - budget), budget));
  while (rows.length < height - 4) rows.push([]);
  rows.push([seg('窗口太小（最小 60×16）', 'warn')]);
  const inputRows = editor.displayRows(Math.max(1, width - 4));
  const contentLines = Math.max(1, Math.min(3, inputRows.length));
  const g = boxGlyphs(env);
  rows.push([seg(`${g.tl}${g.h.repeat(Math.max(0, width - 2))}${g.tr}`, 'border')]);
  for (let index = 0; index < contentLines; index += 1) rows.push(inputLineRow(inputRows[index] ?? '', width, index === 0, env));
  rows.push([seg(`${g.bl}${g.h.repeat(Math.max(0, width - 2))}${g.br}`, 'border')]);
  return makeFrame(width, height, rows);
}
function statusRow(view: TuiView, width: number, env: RenderEnv): Row {
  const state = view.status.lifecycle;
  const kernel = view.status.kernelConnected ? '记忆在线' : '记忆离线';
  const pause = view.status.capturePaused ? `${env.unicode ? '⏸' : '!'} 暂停捕获` : '';
  const suspended = view.status.suspended?.text ?? '';
  const left: Row = [
    seg(truncate(view.status.name, Math.max(1, width - 24)), 'bold'),
    seg(' · ', 'dim'),
    seg(LIFECYCLE_WORD[state], state === 'RUNNING' ? 'accent' : state === 'DREAMING' ? 'emergence' : state === 'SUSPENDED' ? 'warn' : 'plain'),
    seg(' · ', 'dim'),
    seg(kernel, view.status.kernelConnected ? 'dim' : 'warn'),
  ];
  if (pause !== '') left.push(seg(' · ', 'dim'), seg(pause, 'warn'));
  if (suspended !== '') left.push(seg(' · ', 'dim'), seg(suspended, 'warn'));
  const wake = view.status.nextWakeAt === undefined ? '下次唤醒 无安排' : `下次唤醒 ${formatWakeAt(view.status.nextWakeAt, view.status.timeZone)}`;
  const leftWidth = left.reduce((sum, item) => sum + cellWidth(item.text), 0);
  if (cellWidth(wake) + leftWidth + 1 > width) {
    const compact = `${view.status.name} · ${LIFECYCLE_WORD[state]} · ${kernel}${pause === '' ? '' : ` · ${pause}`}`;
    return [seg(truncate(compact, width), 'bold')];
  }
  const gap = Math.max(1, width - leftWidth - cellWidth(wake) - 1);
  return [seg(' ', 'plain'), ...left, seg(' '.repeat(gap)), seg(wake, 'dim'), seg(' ', 'plain')];
}
function workRow(view: TuiView, width: number, env: RenderEnv): Row {
  const work = view.work;
  const turns = `回合 ${bar(work.turns, work.maxTurns, env)} ${work.turns}/${work.maxTurns}`;
  const tokens = `token ${bar(work.tokens, work.maxTokens, env)} ${compactNumber(work.tokens)}/${compactNumber(work.maxTokens)}`;
  const elapsed = work.startedAt === undefined ? '' : ` · 已用 ${formatDuration(Date.now() - work.startedAt)}`;
  const label = work.label === '' ? '工作中' : work.label;
  const text = `${env.unicode ? '⏳' : '*'} ${label}${elapsed} · ${turns} · ${tokens}`;
  const status = Math.max(ratio(work.turns, work.maxTurns), ratio(work.tokens, work.maxTokens)) > 0.8 ? 'warn' : 'accent';
  return [seg(` ${truncate(text, Math.max(1, width - 2))}`, status)];
}
function queueRow(view: TuiView, width: number): Row {
  const text = `排队中 ${view.queued.length} 条 · 将在当前回合结束后注入 · Esc 撤回`;
  return [seg(` ${truncate(text, Math.max(1, width - 2))}`, 'warn')];
}
function failedRow(view: TuiView, width: number): Row {
  const text = `${view.status.failedInbound} 条未送达 · Enter 重发`;
  return [seg(` ${truncate(text, Math.max(1, width - 2))}`, 'error')];
}
function inputBox(editor: LineEditor, width: number, contentLines: number, inputRows: string[], env: RenderEnv): Row[] {
  const g = boxGlyphs(env);
  const inner = Math.max(1, width - 2);
  const rows: Row[] = [[seg(`${g.tl}${g.h.repeat(inner)}${g.tr}`, 'border')]];
  const cursor = editor.cursorPosition(Math.max(1, width - 4));
  const start = Math.max(0, Math.min(cursor.row - contentLines + 1, Math.max(0, inputRows.length - contentLines)));
  const visible: string[] = [];
  for (let index = 0; index < contentLines; index += 1) visible.push(inputRows[start + index] ?? '');
  if (inputRows.length > contentLines) visible[visible.length - 1] = `… ${inputRows.length - contentLines} 行内滚`;
  for (let index = 0; index < contentLines; index += 1) rows.push(inputLineRow(visible[index], width, start + index === 0, env));
  rows.push([seg(`${g.bl}${g.h.repeat(inner)}${g.br}`, 'border')]);
  return rows;
}
function inputLineRow(text: string, width: number, first: boolean, env: RenderEnv): Row {
  const inner = Math.max(1, width - 2);
  const body = padTo(`${first ? '> ' : '  '}${text}`, inner);
  const v = boxGlyphs(env).v;
  return [seg(v, 'border'), seg(body, 'plain'), seg(v, 'border')];
}
function footerRow(view: TuiView, width: number, env: RenderEnv): Row {
  const status = view.status;
  const ratioValue = ratio(status.contextTokens, status.contextSweetSpot);
  const newMessage = view.newMessages ? '有新消息 ↓ ' : '';
  const cache = status.promptCache ? [seg(` 缓存 ${status.promptCache.percent}%`, 'dim')] : [];
  const left: Row = [
    seg(`${newMessage}上下文 `, 'dim'),
    seg(`${bar(status.contextTokens, status.contextSweetSpot, env)} ${Math.round(ratioValue * 100)}% ${compactNumber(status.contextTokens)}/${compactNumber(status.contextSweetSpot)}`, ratioValue > 1 ? 'error' : ratioValue > 0.8 ? 'warn' : 'barFull'),
    ...cache,
  ];
  const middle = `模型 ${status.model}`;
  const cost = `本日 ${compactNumber(status.costTokens)} tok`;
  const workspace = status.showWorkspace ? status.workspace : '';
  const candidates = [[cost, workspace].filter(Boolean).join(' · '), cost, ''];
  const used = left.reduce((sum, item) => sum + cellWidth(item.text), 0);
  let right = '';
  for (const candidate of candidates) {
    if (used + cellWidth(middle) + cellWidth(candidate) + 4 <= width) {
      right = candidate;
      break;
    }
  }
  const remaining = width - used - cellWidth(middle) - cellWidth(right) - 2;
  if (remaining < 0) return [seg(truncate(`${newMessage}上下文 `, width), 'dim')];
  return fitRow([...left, seg('  ', 'dim'), seg(middle, 'dim'), seg(' '.repeat(Math.max(0, remaining))), seg(right, 'dim')], width);
}
function bar(value: number, max: number, env: RenderEnv = { color: true, unicode: true }): string {
  const cells = 5;
  const filled = max <= 0 ? 0 : Math.min(cells, Math.round((value / max) * cells));
  const [full, empty] = env.unicode ? ['▮', '▯'] : ['#', '-'];
  return `${full.repeat(filled)}${empty.repeat(cells - filled)}`;
}
function ratio(value: number, max: number): number {
  return max <= 0 ? 0 : value / max;
}
export function sleepScreen(view: TuiView, width: number, height: number, env: RenderEnv): { rows: Row[] } {
  const elapsed = Date.now() - view.sleepStartedAt();
  const phase = elapsed < 60_000 ? '整理今日' : elapsed < 5 * 60_000 ? '编译' : '浮现准备';
  const lines = [
    `${env.unicode ? '✦' : '*'} 它在做梦`,
    `已进行 ${formatDuration(elapsed)} · 阶段：${phase}`,
    '',
    '[等它醒] 留屏观察      [任意键] 唤醒它',
  ];
  const rows: Row[] = [];
  const top = Math.max(0, Math.floor((height - lines.length) / 2));
  for (let index = 0; index < top; index += 1) rows.push([]);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    rows.push([seg(' '.repeat(Math.max(0, Math.floor((width - cellWidth(line)) / 2)))), seg(line, index === 0 ? 'emergence' : 'dim')]);
  }
  return { rows };
}
export function inputCursorPosition(view: TuiView, editor: LineEditor, size: TuiSize): { row: number; column: number } | undefined {
  const { width, height } = size;
  if (width < MIN_WIDTH || height < MIN_HEIGHT) return undefined;
  if (view.credential) {
    const queueRows = view.queued.length > 0 ? 1 : 0;
    const failedRows = (view.status.failedInbound ?? 0) > 0 ? 1 : 0;
    const transcriptHeight = Math.max(1, height - 2 - queueRows - failedRows - 3);
    const boxTop = 1 + transcriptHeight + queueRows + failedRows;
    const shown = view.credential.secret ? '' : view.credential.value;
    return { row: boxTop + 2, column: 2 + cellWidth(view.credential.prompt) + 1 + cellWidth(shown) };
  }
  const inputRows = editor.displayRows(Math.max(1, width - 4));
  const contentLines = Math.max(1, Math.min(MAX_INPUT_LINES, inputRows.length));
  const queueRows = view.queued.length > 0 ? 1 : 0;
  const failedRows = (view.status.failedInbound ?? 0) > 0 ? 1 : 0;
  const transcriptHeight = Math.max(1, height - 2 - queueRows - failedRows - (contentLines + 2));
  const boxTop = 1 + transcriptHeight + queueRows + failedRows;
  const cursor = editor.cursorPosition(Math.max(1, width - 4));
  const start = Math.max(0, Math.min(cursor.row - contentLines + 1, Math.max(0, inputRows.length - contentLines)));
  return { row: boxTop + 2 + (cursor.row - start), column: 4 + cursor.column };
}
