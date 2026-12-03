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
  whyItMatters: 'Every BST operation (search, insert, delete) walks these links, so tracing them correctly is the base skill for the rest of trees.',
  sections: [
    { title: 'Key terms', kind: 'terms', intro: 'A tree cannot be stored as one row like a list, because a node can have two children. Instead, each node is its own object that points to its children.', items: [
      { term: 'TreeNode<E>', text: 'one node object: an `element` (the value it stores) plus two links, `left` and `right`, to its children' },
      { term: 'root', text: 'the reference to the top node; every node is reached from it. `root == null` means the tree is empty' },
      { term: 'leaf', text: 'a node whose left and right are both null, such as 45 or 57 in the example tree' },
    ] },
    { title: 'One node = value + two arrows', kind: 'points', intro: 'Think of each node as a box with one value and two arrows. The arrows are references to other TreeNode objects, or null when there is no child.', items: [
      { term: 'Missing child', text: 'stored as **null**, never as a dummy node; null means "no child here"' },
      { term: 'New node', text: '`new TreeNode<>(o)` sets only element, so left and right start as null and the node starts as a leaf' },
      { term: 'Access', text: 'there is no index: every node is reached from root by following left/right one step at a time' },
    ] },
    { title: 'The TreeNode class', kind: 'points', intro: 'The class is a linked list Node with one more link. Its fields have the same type as the class itself, which is what lets nodes point to nodes.', items: [
      { term: 'Fields', text: '`E element`, `TreeNode<E> left`, `TreeNode<E> right`' },
      { term: 'Constructor', text: 'takes the element only; the links are set later, when children are attached' },
      { term: 'Generic E', text: 'the element type, so one class serves trees of any value type' },
    ] },
    { title: 'Tracing a path safely', kind: 'steps', intro: 'A path like root.left.right is read left to right, one link at a time. Each step can hit null, so check null before you step.', items: [
      { term: '', text: 'Start at root (60 in the example tree); if root == null, the tree is empty — stop' },
      { term: '', text: 'Follow each `.left` / `.right` in order, checking the node is not null before you step' },
      { term: '', text: 'The node you land on is the answer; null means that child does not exist' },
    ] },
  ],
  workedExample: { title: 'root.left.right in the example tree', setup: 'The tree has root 60, with 55 on its left and 100 on its right; 55 has children 45 and 57.',
    steps: ['root is 60 (not null)', 'root.left is 55 (not null)', 'root.left.right is 57'], result: '57' },
  diagram: { kind: 'tree', nodes: [], edges: [], highlight: ['n60', 'n55', 'n57'], labels: [{ target: 'n60', text: 'root' }],
    caption: 'root.left.right is 57' },
  table: { title: 'List Node vs TreeNode', headers: ['', 'Linked list Node', 'TreeNode'],
    rows: [['Links', 'next', 'left, right'], ['End marker', 'next == null', 'left/right == null']] },
  code: { language: 'java', source: 'class TreeNode<E> {\n  E element;\n  TreeNode<E> left;\n  TreeNode<E> right;\n}' },
  traps: ['Reading root.left.right without a null check → check root and root.left first (NullPointerException)',
    'Treating null as a node → null means "no child here"'],
  examTips: ['Trace a path like root.right.left on a drawn tree', 'Handle the empty tree (root == null) first'],
};
