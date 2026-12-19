import { describe, expect, test } from 'bun:test';
import { humanizeReply } from '../src/channels/telegram.ts';

const LONG = '明天的会改到下午三点了，你上午可以慢慢来，不用赶。我把周四那份表格先整理出来，顺手把上周的数字也对了一遍。你回来以后我们再一起过，哪一行不确定就留着，明天问清楚再填。对了，窗台那盆绿萝我挪到有光的地方了，浇水的日子我贴在冰箱上。';

describe('reply bubbles', () => {
  test('a short reply stays one message', () => {
    expect(humanizeReply('好，我记下了。')).toEqual(['好，我记下了。']);
  });

  test('a long reply becomes 2-4 ordered bubbles that keep every word', () => {
    const bubbles = humanizeReply(LONG);
    expect(bubbles.length).toBeGreaterThanOrEqual(2);
    expect(bubbles.length).toBeLessThanOrEqual(4);
    expect(bubbles.join('')).toBe(LONG);
    let cursor = 0;
    for (const bubble of bubbles) {
      const at = LONG.indexOf(bubble, cursor);
      expect(at).toBe(cursor);
      cursor = at + bubble.length;
    }
    expect(bubbles.every((bubble) => bubble.length > 0)).toBe(true);
  });

  test('the last bubble gets one on-context emoji, and an emoji already there is left alone', () => {
    const happy = `${LONG}今天很开心。`;
    const bubbles = humanizeReply(happy);
    expect(bubbles.at(-1)).toEndWith('😊');
    expect(happy).not.toContain('😊');
    const already = humanizeReply(`${LONG}我先笑一个 🙂`);
    expect(already.at(-1)).not.toContain('😊');
    expect(already.join('')).toBe(`${LONG}我先笑一个 🙂`);
  });

  test('English sentences keep their spaces and also stay within four bubbles', () => {
    const text = 'The deploy window moved to Tuesday afternoon, so nothing ships tonight. I checked the migration list twice and nothing references the old table. Your notes are on the desk where you left them. I also watered the plants while waiting.';
    const bubbles = humanizeReply(text);
    expect(bubbles.length).toBeGreaterThanOrEqual(2);
    expect(bubbles.length).toBeLessThanOrEqual(4);
    expect(bubbles.join(' ')).toBe(text);
    expect(bubbles.every((bubble) => bubble.startsWith(' '))).toBe(false);
  });
});
