import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import fixtures from '../fixtures/find-item-matcher.json';
import { parseUiHierarchy } from '@electron/main/services/android-inspector/ui-hierarchy-parser';
import { matchFindItem } from '@domain/android-inspector/find-item-matcher';
import { SELECTOR_HIERARCHY_MAX_BYTES } from '@domain/android-inspector/android-inspector';
import { DefaultAndroidInspectorService } from '@electron/main/services/android-inspector/android-inspector-service';
import type { AdbClient } from '@electron/main/adapters/android/adb-client';

describe('T30 simple keyword Runtime parity and capture reuse', () => {
  it('uses the exact Runtime fixture', () => {
    expect(
      createHash('sha256')
        .update(readFileSync('tests/fixtures/find-item-matcher.json'))
        .digest('hex'),
    ).toBe('d8e73890e8fc3358c133d3df959b8a4ac3bb75ed968eea1692dd347727c7631b');
  });
  it.each(fixtures.cases)('$id', (vector) => {
    const parsed = parseUiHierarchy(vector.xml);
    expect(parsed.selectorHierarchy).toBeDefined();
    const got = matchFindItem(
      vector.match,
      vector.inputs,
      parsed.selectorHierarchy!,
      vector.display,
    );
    const expected = vector.expected as {
      error?: { code: string; reason: string };
      container?: number[];
      target?: unknown;
    };
    if (expected.error) {
      expect(got.error).toEqual(expected.error);
      return;
    }
    expect(got.error).toBeUndefined();
    const b = got.container!;
    expect([b.left, b.top, b.right, b.bottom]).toEqual(expected.container);
    const t = got.target;
    expect(
      t
        ? {
            bounds: [t.bounds.left, t.bounds.top, t.bounds.right, t.bounds.bottom],
            point: t.point,
            text: t.text,
            contentDescription: t.contentDescription,
          }
        : null,
    ).toEqual(expected.target);
  });
  it('preserves raw Unicode and wrapper structure while keeping ordinary Inspector values', () => {
    const parsed = parseUiHierarchy(
      '<hierarchy><node resource-id="  homeLazyColumn  " bounds="[0,0][100,200]"><node><node text="  Tiếng Việt 🐱  " content-desc="  " enabled="false" bounds="[1,2][30,40]"/></node></node></hierarchy>',
    );
    expect(parsed.nodes[0].resourceId).toBe('  homeLazyColumn  ');
    expect(parsed.selectorHierarchy!.nodes.map((n) => [n.parent, n.subtreeEnd])).toEqual([
      [-1, 4],
      [0, 4],
      [1, 4],
      [2, 4],
    ]);
    expect(parsed.selectorHierarchy!.nodes[3]).toMatchObject({
      text: '  Tiếng Việt 🐱  ',
      contentDescription: '  ',
      enabled: false,
    });
    expect(parsed.nodes.at(-1)).toMatchObject({ text: 'Tiếng Việt 🐱', enabled: false });
    const out = matchFindItem(
      'EQ',
      { containerResourceId: '  homeLazyColumn  ', keyword: '  Tiếng Việt 🐱  ' },
      parsed.selectorHierarchy!,
      { width: 100, height: 200 },
    );
    expect(out.target?.text).toBe('  Tiếng Việt 🐱  ');
  });
  it('rejects invalid complete documents and disables only rich matching for incompatible metadata', () => {
    for (const xml of [
      '<hierarchy><node text="a" text="b"/></hierarchy>',
      '<hierarchy><node/></hierarchy><node/>',
      '<hierarchy><node/></hierarchy><',
      '<!DOCTYPE hierarchy><hierarchy/>',
    ])
      expect(() => parseUiHierarchy(xml)).toThrow();
    for (const attributes of ['enabled="yes"']) {
      const parsed = parseUiHierarchy(
        `<hierarchy><node ${attributes}><node bounds="[1,1][5,5]"/></node></hierarchy>`,
      );
      expect(parsed.selectorHierarchy).toBeUndefined();
      expect(parsed.nodes.length).toBeGreaterThan(0);
      expect(parsed.warnings.join(' ')).toContain('preview unavailable');
    }
    for (const bounds of ['[0,0][2147483648,5]', '[5,0][1,5]', 'invalid']) {
      const parsed = parseUiHierarchy(
        `<hierarchy><node resource-id="list" text="Keep metadata" bounds="${bounds}"><node bounds="[1,1][5,5]"/></node></hierarchy>`,
      );
      expect(parsed.selectorHierarchy?.nodes[1]).toMatchObject({
        resourceId: 'list',
        text: 'Keep metadata',
        invalidBounds: true,
      });
      expect(parsed.nodes).toHaveLength(0);
      expect(parsed.warnings.join(' ')).not.toContain('preview unavailable');
      expect(
        matchFindItem(
          'EQ',
          { containerResourceId: 'list', keyword: 'Goal' },
          parsed.selectorHierarchy!,
          { width: 100, height: 200 },
        ).error,
      ).toEqual({ code: 'COMMAND_FAILED', reason: 'container_bounds_invalid' });
    }
    expect(
      parseUiHierarchy('<hierarchy>unexpected<node/></hierarchy>').selectorHierarchy,
    ).toBeUndefined();
    expect(
      parseUiHierarchy('<hierarchy xmlns="urn:other"><node bounds="[0,0][1,1]"/></hierarchy>')
        .selectorHierarchy,
    ).toBeUndefined();
    expect(
      parseUiHierarchy(`<hierarchy><!--${'x'.repeat(SELECTOR_HIERARCHY_MAX_BYTES)}--></hierarchy>`)
        .selectorHierarchy,
    ).toBeUndefined();
  });
  it('gates preview on verified orientation while preserving existing coordinate capture behavior', async () => {
    const screenshot = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(screenshot);
    screenshot.write('IHDR', 12);
    screenshot.writeUInt32BE(100, 16);
    screenshot.writeUInt32BE(200, 20);
    const adb = {
      listDevices: async () => [{ deviceId: 'device', usable: true, status: 'device' }],
      captureScreenshot: async () => screenshot,
      getScreenSize: async () => 'Physical size: 100x200',
      captureHierarchy: async () => fixtures.cases[0].xml,
    };
    const service = new DefaultAndroidInspectorService(adb as unknown as AdbClient);
    expect((await service.capture('device')).selectorHierarchy).toBeDefined();
    adb.getScreenSize = async () => 'Physical size: 200x100';
    const swapped = await service.capture('device');
    expect(swapped.nodes.length).toBeGreaterThan(0);
    expect(swapped.selectorHierarchy).toBeUndefined();
    expect(swapped.warnings.join(' ')).toContain('orientation');
  });
});

describe('T30 bounded keyword traversal', () => {
  it('handles deep matching ancestors without recursion or subtree rescans', () => {
    const xml =
      '<hierarchy><node resource-id="list" bounds="[0,0][100,200]">' +
      '<node text="Goal" bounds="[0,0][100,100]">'.repeat(3000) +
      '<node text="Goal" bounds="[10,20][30,40]"/>' +
      '</node>'.repeat(3000) +
      '</node></hierarchy>';
    const parsed = parseUiHierarchy(xml);
    expect(
      matchFindItem(
        'EQ',
        { containerResourceId: 'list', keyword: 'Goal' },
        parsed.selectorHierarchy!,
        { width: 100, height: 200 },
      ).target?.point,
    ).toEqual([20, 30]);
  });
});
