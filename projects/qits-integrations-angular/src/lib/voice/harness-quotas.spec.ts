import { harnessDisplayName, parseHarnessQuotas, utcMinute } from './harness-quotas';

describe('harness-quotas (qits-6199)', () => {
  const NOW = Date.parse('2027-01-02T10:30:00Z');

  describe('utcMinute', () => {
    it('formats valid ISO instants as YYYY-MM-DD HH:MM UTC and normalizes timezone offsets to UTC', () => {
      expect(utcMinute('2027-01-02T15:30:45Z')).toBe('2027-01-02 15:30 UTC');
      expect(utcMinute('2027-01-02T17:45:00+02:00')).toBe('2027-01-02 15:45 UTC');
    });

    it('returns empty string for null, undefined, blank, or invalid instants', () => {
      expect(utcMinute(undefined)).toBe('');
      expect(utcMinute(null)).toBe('');
      expect(utcMinute('')).toBe('');
      expect(utcMinute('   ')).toBe('');
      expect(utcMinute('not-a-timestamp')).toBe('');
    });
  });

  describe('harnessDisplayName', () => {
    it('maps known harnesses case-insensitively and preserves unknown codes trimmed', () => {
      expect(harnessDisplayName('AGY')).toBe('Antigravity');
      expect(harnessDisplayName(' agy ')).toBe('Antigravity');
      expect(harnessDisplayName('CLAUDE')).toBe('Claude Code');
      expect(harnessDisplayName('claude')).toBe('Claude Code');
      expect(harnessDisplayName('  CODEX  ')).toBe('CODEX');
      expect(harnessDisplayName('   ')).toBe('');
      expect(harnessDisplayName(null)).toBe('');
      expect(harnessDisplayName(undefined)).toBe('');
    });
  });

  describe('parseHarnessQuotas', () => {
    it('returns empty array when payload is missing, non-object, or lacks a quotas array', () => {
      expect(parseHarnessQuotas(null, NOW)).toEqual([]);
      expect(parseHarnessQuotas(undefined, NOW)).toEqual([]);
      expect(parseHarnessQuotas('invalid', NOW)).toEqual([]);
      expect(parseHarnessQuotas([], NOW)).toEqual([]);
      expect(parseHarnessQuotas({ settings: { harnesses: ['AGY'] } }, NOW)).toEqual([]);
    });

    it('computes quota left with floor + clamping, excludes counts: false, orders FIVE_HOUR before WEEKLY, and omits unreported windows', () => {
      const result = parseHarnessQuotas(
        {
          settings: { harnesses: ['AGY', 'CLAUDE'] },
          quotas: [
            {
              harness: 'AGY',
              group: '3p',
              counts: false,
              window: 'FIVE_HOUR',
              usedPercent: 95,
              resetsAt: '2027-01-02T12:00:00Z',
            },
            {
              harness: 'AGY',
              group: 'gemini',
              counts: true,
              window: 'WEEKLY',
              usedPercent: 7.16,
              resetsAt: '2027-01-07T00:00:00Z',
            },
            {
              harness: 'AGY',
              group: 'gemini',
              counts: true,
              window: 'FIVE_HOUR',
              usedPercent: 18.84,
              resetsAt: '2027-01-02T15:00:00Z',
            },
            {
              harness: 'CLAUDE',
              counts: true,
              window: 'WEEKLY',
              usedPercent: 97,
              resetsAt: '2027-01-05T18:00:00Z',
              heldUntil: '2027-01-05T18:00:00Z',
            },
          ],
        },
        NOW,
      );

      expect(result).toHaveLength(2);

      expect(result[0].harness).toBe('AGY');
      expect(result[0].name).toBe('Antigravity');
      expect(result[0].limits).toEqual([
        expect.objectContaining({
          window: 'FIVE_HOUR',
          label: '5h',
          leftPercent: 82,
          resetPassed: false,
          resetAtText: '2027-01-02 15:00 UTC',
          held: false,
        }),
        expect.objectContaining({
          window: 'WEEKLY',
          label: 'Weekly',
          leftPercent: 93,
          resetPassed: false,
          resetAtText: '2027-01-07 00:00 UTC',
          held: false,
        }),
      ]);

      expect(result[1].harness).toBe('CLAUDE');
      expect(result[1].name).toBe('Claude Code');
      expect(result[1].limits).toEqual([
        expect.objectContaining({
          window: 'WEEKLY',
          label: 'Weekly',
          leftPercent: 3,
          resetPassed: false,
          resetAtText: '2027-01-05 18:00 UTC',
          held: true,
        }),
      ]);
    });

    it('clamps out-of-range usedPercent to 0..100 left and ignores non-finite values', () => {
      const result = parseHarnessQuotas(
        {
          settings: { harnesses: ['AGY'] },
          quotas: [
            {
              harness: 'AGY',
              counts: true,
              window: 'FIVE_HOUR',
              usedPercent: -12.5,
              resetsAt: '2027-01-02T14:00:00Z',
            },
            {
              harness: 'AGY',
              counts: true,
              window: 'WEEKLY',
              usedPercent: 108.9,
              resetsAt: '2027-01-08T00:00:00Z',
            },
            {
              harness: 'AGY',
              counts: true,
              window: 'MONTHLY',
              usedPercent: Number.NaN,
              resetsAt: '2027-02-01T00:00:00Z',
            },
            {
              harness: 'AGY',
              counts: true,
              window: 'DAILY',
              usedPercent: Number.POSITIVE_INFINITY,
              resetsAt: '2027-01-03T00:00:00Z',
            },
          ],
        },
        NOW,
      );

      expect(result[0].limits.map((l) => [l.label, l.leftPercent])).toEqual([
        ['5h', 100],
        ['Weekly', 0],
      ]);
    });

    it('treats passed resetsAt (<= now) as 100% left and not held even if stale usage or heldUntil is present', () => {
      const result = parseHarnessQuotas(
        {
          settings: { harnesses: ['AGY', 'CLAUDE'] },
          quotas: [
            {
              harness: 'AGY',
              counts: true,
              window: 'FIVE_HOUR',
              usedPercent: 94.5,
              resetsAt: '2027-01-02T10:00:00Z',
              heldUntil: '2027-01-02T12:00:00Z',
            },
            {
              harness: 'CLAUDE',
              counts: true,
              window: 'WEEKLY',
              usedPercent: 80,
              resetsAt: '2027-01-02T10:30:00Z',
            },
          ],
        },
        NOW,
      );

      expect(result[0].limits[0]).toMatchObject({
        label: '5h',
        leftPercent: 100,
        resetPassed: true,
        resetAtText: '2027-01-02 10:00 UTC',
        held: false,
      });
      expect(result[1].limits[0]).toMatchObject({
        label: 'Weekly',
        leftPercent: 100,
        resetPassed: true,
        resetAtText: '2027-01-02 10:30 UTC',
        held: false,
      });
    });

    it('returns empty limits (Not known) for a configured harness with no counting quotas or only counts: false entries', () => {
      const result = parseHarnessQuotas(
        {
          settings: { harnesses: ['AGY', 'CLAUDE', 'CODEX'] },
          quotas: [
            {
              harness: 'AGY',
              group: '3p',
              counts: false,
              window: 'FIVE_HOUR',
              usedPercent: 45,
              resetsAt: '2027-01-02T15:00:00Z',
            },
            {
              harness: 'CLAUDE',
              counts: true,
              window: 'WEEKLY',
              usedPercent: 25,
              resetsAt: '2027-01-06T00:00:00Z',
            },
          ],
        },
        NOW,
      );

      expect(result).toEqual([
        { harness: 'AGY', name: 'Antigravity', limits: [] },
        {
          harness: 'CLAUDE',
          name: 'Claude Code',
          limits: [
            expect.objectContaining({
              window: 'WEEKLY',
              label: 'Weekly',
              leftPercent: 75,
              resetAtText: '2027-01-06 00:00 UTC',
            }),
          ],
        },
        { harness: 'CODEX', name: 'CODEX', limits: [] },
      ]);
    });

    it('handles null or invalid resetsAt without treating the window as passed', () => {
      const result = parseHarnessQuotas(
        {
          settings: { harnesses: ['CLAUDE'] },
          quotas: [
            {
              harness: 'CLAUDE',
              counts: true,
              window: 'FIVE_HOUR',
              usedPercent: 40,
              resetsAt: null,
            },
            {
              harness: 'CLAUDE',
              counts: true,
              window: 'WEEKLY',
              usedPercent: 60,
              resetsAt: 'not-a-date',
            },
          ],
        },
        NOW,
      );

      expect(result[0].limits).toEqual([
        expect.objectContaining({
          label: '5h',
          leftPercent: 60,
          resetPassed: false,
          resetAtText: '',
        }),
        expect.objectContaining({
          label: 'Weekly',
          leftPercent: 40,
          resetPassed: false,
          resetAtText: '',
        }),
      ]);
    });

    it('deduplicates configured harnesses, preserves unknown window labels after standard windows, and falls back to counting quotas when settings.harnesses is absent or empty', () => {
      const deduped = parseHarnessQuotas(
        {
          settings: { harnesses: [' agy ', 'AGY', '', 'claude'] },
          quotas: [
            {
              harness: 'agy',
              counts: true,
              window: 'DAILY',
              usedPercent: 12,
              resetsAt: '2027-01-03T00:00:00Z',
            },
            {
              harness: 'AGY',
              counts: true,
              window: 'FIVE_HOUR',
              usedPercent: 20,
              resetsAt: '2027-01-02T14:00:00Z',
            },
          ],
        },
        NOW,
      );
      expect(deduped.map((h) => h.harness)).toEqual(['AGY', 'CLAUDE']);
      expect(deduped[0].limits.map((l) => l.label)).toEqual(['5h', 'DAILY']);
      expect(deduped[1].limits).toEqual([]);

      const fallback = parseHarnessQuotas(
        {
          settings: { harnesses: [] },
          quotas: [
            {
              harness: 'AGY',
              group: '3p',
              counts: false,
              window: 'FIVE_HOUR',
              usedPercent: 50,
              resetsAt: '2027-01-02T14:00:00Z',
            },
            {
              harness: 'CLAUDE',
              counts: true,
              window: 'WEEKLY',
              usedPercent: 10,
              resetsAt: '2027-01-06T00:00:00Z',
            },
          ],
        },
        NOW,
      );
      expect(fallback.map((h) => h.harness)).toEqual(['CLAUDE']);
      expect(fallback[0].limits[0].leftPercent).toBe(90);
    });
  });
});
