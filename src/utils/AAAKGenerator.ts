import { logger } from '../utils/Logger.js';
export class AAAKGenerator {
  async generateSummary(content: string, type: string = 'chat', importance: number = 3): Promise<string> {
    try {
      const summary = this.ruleBasedCompress(content, type, importance);
      logger.debug(`AAAK: generated summary (${summary.length} chars from ${content.length})`);
      return summary;
    } catch (error) {
      logger.error('AAAK generation failed:', error);
      return content; // 回退到原始内容
    }
  }
  generateSummarySync(content: string, type: string = 'chat', importance: number = 3): string {
    return this.ruleBasedCompress(content, type, importance);
  }
  private ruleBasedCompress(content: string, type: string, importance: number): string {
    const stars = '★'.repeat(importance);
    switch (type) {
      case 'code':
        return this.compressCode(content, stars);
      case 'chat':
        return this.compressChat(content, stars);
      case 'doc':
        return this.compressDoc(content, stars);
      case 'command':
        return this.compressCommand(content, stars);
      default:
        return this.compressGeneric(content, stars);
    }
  }
  private compressCode(content: string, stars: string): string {
    const lines = content.split('\n').filter(l => l.trim().length > 0);
    const functions = content.match(/(?:function|const|let|class|def|async)\s+(\w+)/g) || [];
    const imports = content.match(/import\s+.*?from\s+['"](.+?)['"]/g) || [];
    let summary = '';
    if (functions.length > 0) {
      summary += 'FUNC:' + functions.slice(0, 5).join(', ');
    }
    if (imports.length > 0) {
      if (summary) summary += ' | ';
      summary += 'IMP:' + imports.slice(0, 3).join(', ');
    }
    if (content.includes('//') || content.includes('/*')) {
      const comments = content.match(/\/\/(.+)$|\/\*(.+)\*\//g);
      if (comments && comments.length > 0) {
        if (summary) summary += ' | ';
        summary += 'NOTE:' + comments[0].replace(/\/\/|\/\*|\*\//g, '').trim().slice(0, 50);
      }
    }
    return summary ? `${summary} | ${stars}` : `${stars}`;
  }
  private compressChat(content: string, stars: string): string {
    const lines = content.split('\n').filter(l => l.trim().length > 0);
    const users = content.match(/(?:^|\s)([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)(?=\s|$|:)/g) || [];
    const userMatches = users.map(u => u.trim()).filter(u => u.length > 2).slice(0, 3);
    const decisions = content.match(/(?:决定|决定|decision|decided|选择|choose|使用|using|采用|adopt)/gi) || [];
    const projects = content.match(/(?:PROJ|Project|项目)[:\s]+(\w+)/gi) || [];
    const techs = content.match(/(?:使用|using|技术|tech)[:\s]+(\w+)/gi) || [];
    let summary = '';
    if (userMatches.length > 0) {
      summary += 'USERS:' + userMatches.join(', ');
    }
    if (decisions.length > 0) {
      if (summary) summary += ' | ';
      summary += 'DECISION:' + decisions[0];
    }
    if (projects.length > 0 || techs.length > 0) {
      if (summary) summary += ' | ';
      summary += 'PROJ:' + (projects[0] || '') + ' TECH:' + (techs[0] || '');
    }
    const causeLine = firstLineWithCause(content);
    if (causeLine !== undefined) {
      if (summary) summary += ' | ';
      summary += `→${causeLine.slice(0, 50)}`;
    }
    return summary ? `${summary} | ${stars}` : `${stars}`;
  }
  private compressDoc(content: string, stars: string): string {
    const titleMatch = content.match(/(?:^#?\s*(.+)$)/m);
    const title = titleMatch ? titleMatch[1].trim().slice(0, 30) : '';
    const bullets = content.match(/(?:^[-*]\s*(.+)$)/gm) || [];
    const keyPoints = bullets.slice(0, 3).map(b => b.replace(/^[-*]\s*/, '').trim()).join('; ');
    let summary = '';
    if (title) {
      summary += 'TITLE:' + title;
    }
    if (keyPoints) {
      if (summary) summary += ' | ';
      summary += 'POINTS:' + keyPoints;
    }
    return summary ? `${summary} | ${stars}` : `${stars}`;
  }
  private compressCommand(content: string, stars: string): string {
    const cmdMatch = content.match(/(?:^\s*)(\$\s*\w+|\w+)(?:\s+(.+))?/m);
    const cmd = cmdMatch ? cmdMatch[1].trim() : '';
    const args = cmdMatch && cmdMatch[2] ? cmdMatch[2].trim().slice(0, 30) : '';
    const output = content.match(/(?:output|result)[:\s]*(.+)/i) || [];
    let summary = '';
    if (cmd) {
      summary += 'CMD:' + cmd;
    }
    if (args) {
      if (summary) summary += ' | ';
      summary += 'ARGS:' + args;
    }
    if (output.length > 0) {
      if (summary) summary += ' | ';
      summary += 'OUT:' + output[0]?.slice(0, 30) || "";
    }
    return summary ? `${summary} | ${stars}` : `${stars}`;
  }
  private compressGeneric(content: string, stars: string): string {
    const truncated = content.slice(0, 100).replace(/\n/g, ' ').trim();
    return `CONTENT:${truncated}... | ${stars}`;
  }
  parseAAAK(aaak: string): {
    entities: string[];
    decision?: string;
    cause?: string;
    importance: number;
  } {
    const entities: string[] = [];
    let decision: string | undefined;
    let cause: string | undefined;
    let importance = 3;
    const starMatch = aaak.match(/★+/);
    if (starMatch) {
      importance = starMatch[0].length;
    }
    const entityMatches = aaak.match(/(?:USERS|PROJ|TECH|FUNC|IMP)[:]([^|]+)/g) || [];
    for (const match of entityMatches) {
      const [, value] = match.split(':');
      if (value) entities.push(value.trim());
    }
    const decisionMatch = aaak.match(/DECISION[:]([^|]+)/);
    if (decisionMatch) {
      decision = decisionMatch[1].trim();
    }
    const causeMatch = aaak.match(/→(.+?)(?:$|\|)/);
    if (causeMatch) {
      cause = causeMatch[1].trim();
    }
    return { entities, decision, cause, importance };
  }
}
export const aaakGenerator = new AAAKGenerator();
const CAUSE_MARKERS = /因为|due to|because|因此|therefore|导致|lead to/i;
function firstLineWithCause(content: string): string | undefined {
  for (const line of content.split('\n')) {
    const match = CAUSE_MARKERS.exec(line);
    if (!match || match.index === 0) continue;
    if (match.index + match[0].length >= line.length) continue;
    return line;
  }
  return undefined;
}
