
import type { TemporalConstraint } from '../types/query-ir.js';

export const TEMPORAL_KEYWORDS: Record<string, TemporalConstraint> = {
  '今天': { relative: 'today' },
  '昨天': { relative: 'yesterday' },
  '本周': { relative: 'this_week' },
  '上周': { relative: 'last_week' },
  '这个月': { relative: 'this_month' },
  '上个月': { relative: 'last_month' },
  '今年': { relative: 'this_year' },
  '去年': { relative: 'last_year' },
  '近半年': { relative: 'past_six_months' },
  '过去半年': { relative: 'past_six_months' },
  '近一年': { relative: 'past_year' },
  '过去一年': { relative: 'past_year' },
  '半年前': { relative: 'around_half_year_ago' },
  'today': { relative: 'today' },
  'yesterday': { relative: 'yesterday' },
  'this week': { relative: 'this_week' },
  'last week': { relative: 'last_week' },
  'this year': { relative: 'this_year' },
  'last year': { relative: 'last_year' },
  'past six months': { relative: 'past_six_months' },
  'last 6 months': { relative: 'past_six_months' },
  'past year': { relative: 'past_year' },
  'half year ago': { relative: 'around_half_year_ago' }
};
