import { describe, expect, it } from 'vitest';
import { buildPickerTree, filterPaths, selectionState, toggleFiles } from '../../src/utils/filePicker';

const PATHS = ['README.md', 'src/app.js', 'src/utils/format.js', 'src/utils/dates.js', 'lib/index.js', 'src/app.js'];

describe('buildPickerTree', () => {
  it('nests files under their folders, folders first, alphabetical, ignoring duplicates', () => {
    const tree = buildPickerTree(PATHS);
    expect(tree.children.map((c) => `${c.type}:${c.name}`)).toEqual(['folder:lib', 'folder:src', 'file:README.md']);
    const src = tree.children.find((c) => c.name === 'src');
    expect(src.children.map((c) => `${c.type}:${c.name}`)).toEqual(['folder:utils', 'file:app.js']);
    expect(src.children[0].children.map((c) => c.path)).toEqual(['src/utils/dates.js', 'src/utils/format.js']);
  });

  it('lists every file below a folder, however deep, once', () => {
    const tree = buildPickerTree(PATHS);
    expect(tree.files).toHaveLength(5);
    expect(tree.children.find((c) => c.name === 'src').files.sort()).toEqual(['src/app.js', 'src/utils/dates.js', 'src/utils/format.js']);
  });

  it('copes with an empty list and blank paths', () => {
    expect(buildPickerTree([]).children).toEqual([]);
    expect(buildPickerTree(['', '/']).children).toEqual([]);
  });
});

describe('filterPaths', () => {
  it('returns everything for a blank query', () => {
    expect(filterPaths(PATHS, '  ')).toBe(PATHS);
  });
  it('matches case-insensitively anywhere in the path and requires every word', () => {
    expect(filterPaths(PATHS, 'UTILS')).toEqual(['src/utils/format.js', 'src/utils/dates.js']);
    expect(filterPaths(PATHS, 'src format')).toEqual(['src/utils/format.js']);
    expect(filterPaths(PATHS, 'nothing')).toEqual([]);
  });
});

describe('selection helpers', () => {
  it('reports none / some / all', () => {
    const files = ['a', 'b'];
    expect(selectionState(files, new Set())).toBe('none');
    expect(selectionState(files, new Set(['a']))).toBe('some');
    expect(selectionState(files, new Set(['a', 'b', 'c']))).toBe('all');
    expect(selectionState([], new Set(['a']))).toBe('none');
  });
  it('adds without duplicates, keeps pick order, and removes', () => {
    expect(toggleFiles(['x'], ['a', 'x', 'b'], true)).toEqual(['x', 'a', 'b']);
    expect(toggleFiles(['x', 'a', 'b'], ['a', 'b'], false)).toEqual(['x']);
    expect(toggleFiles([], [], true)).toEqual([]);
  });
});
