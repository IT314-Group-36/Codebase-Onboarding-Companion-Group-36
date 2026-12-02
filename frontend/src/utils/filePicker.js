/**
 * Helpers for the folder-wise file picker used by the Tasks form.
 * Pure functions, no React, so they are easy to test.
 */

/** Root-level files sort after folders, and everything is alphabetical (case-insensitive) inside a folder. */
function byName(a, b) {
  if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

/**
 * Turns a flat list of repository paths into a nested tree:
 *   { type: 'folder', name, path, children: [...], files: [every file path below it] }
 *   { type: 'file', name, path }
 * Duplicate paths are ignored. The returned root is the folder with path ''.
 */
export function buildPickerTree(paths) {
  const root = { type: 'folder', name: '', path: '', children: [], files: [] };
  const folders = new Map([['', root]]);
  for (const path of [...new Set(paths)]) {
    const parts = path.split('/').filter(Boolean);
    if (!parts.length) continue;
    const chain = [root];
    let current = '';
    parts.slice(0, -1).forEach((part) => {
      current = current ? `${current}/${part}` : part;
      let folder = folders.get(current);
      if (!folder) {
        folder = { type: 'folder', name: part, path: current, children: [], files: [] };
        folders.set(current, folder);
        chain[chain.length - 1].children.push(folder);
      }
      chain.push(folder);
    });
    chain[chain.length - 1].children.push({ type: 'file', name: parts[parts.length - 1], path });
    chain.forEach((folder) => folder.files.push(path));
  }
  const sort = (folder) => {
    folder.children.sort(byName);
    folder.children.forEach((child) => child.type === 'folder' && sort(child));
  };
  sort(root);
  return root;
}

/** Case-insensitive match on the whole path; every space-separated word must appear. */
export function filterPaths(paths, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return paths;
  return paths.filter((path) => {
    const lower = path.toLowerCase();
    return words.every((word) => lower.includes(word));
  });
}

/** 'none' | 'some' | 'all': how many of `files` are selected. */
export function selectionState(files, selected) {
  if (!files.length) return 'none';
  const count = files.filter((file) => selected.has(file)).length;
  if (count === 0) return 'none';
  return count === files.length ? 'all' : 'some';
}

/** Adds (select = true) or removes (select = false) every path in `files`, keeping the order the user picked them in. */
export function toggleFiles(selected, files, select) {
  if (!select) {
    const drop = new Set(files);
    return selected.filter((path) => !drop.has(path));
  }
  const have = new Set(selected);
  return [...selected, ...files.filter((path) => !have.has(path))];
}
