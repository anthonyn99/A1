// A cheat-sheet answer for the TreeNode lesson (fixtures/lesson-v2.mjs), written
// the way a chat model answers: optional fields left out, the running example
// asked for with an empty tree. Shared by test-cheat-sheet.mjs,
// test-breakdown.mjs and verify-breakdown.mjs.

export const TREENODE_KEYS = [
  'A binary tree is stored as linked TreeNode objects',
  'Each TreeNode holds element, left and right',
  'A missing child is null',
  'root == null means the tree is empty',
  'Null-check before following left or right',
];

export const TREENODE_SHEET = {
  tldr: 'A binary tree is a set of linked **TreeNode** objects, each holding an element and left/right links, reached from `root`.',
  sections: [
    { title: 'Key terms', kind: 'terms', items: [
      { term: 'TreeNode<E>', text: 'one node object: an `element` plus two links, `left` and `right`' },
      { term: 'root', text: 'the reference to the top node; `root == null` means the tree is empty' },
      { term: 'leaf', text: 'a node whose left and right are both null' },
    ] },
    { title: 'How the links work', kind: 'points', items: [
      { term: 'Missing child', text: 'stored as **null**, never as a dummy node' },
      { term: 'New node', text: '`new TreeNode<>(o)` sets only element, so it starts as a leaf' },
      { term: 'Access', text: 'every node is reached from root by following left/right' },
    ] },
    { title: 'Tracing a path', kind: 'steps', items: [
      { term: '', text: 'Start at root (60)' },
      { term: '', text: 'Follow each `.left` / `.right` in order, left to right' },
      { term: '', text: 'root.left.right: 60 → 55 → 57' },
    ] },
  ],
  diagram: { kind: 'tree', nodes: [], edges: [], highlight: ['n60', 'n55', 'n57'], labels: [{ target: 'n60', text: 'root' }],
    caption: 'root.left.right is 57' },
  table: { title: 'List Node vs TreeNode', headers: ['', 'Linked list Node', 'TreeNode'],
    rows: [['Links', 'next', 'left, right'], ['End marker', 'next == null', 'left/right == null']] },
  code: { language: 'java', source: 'class TreeNode<E> {\n  E element;\n  TreeNode<E> left;\n  TreeNode<E> right;\n}' },
  traps: ['Reading root.left.right without a null check → check root and root.left first (NullPointerException)',
    'Treating null as a node → null means "no child here"'],
  examTips: ['Trace a path like root.right.left on a drawn tree', 'Handle the empty tree (root == null) first'],
};
