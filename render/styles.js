// Looks for the realistic model renderer. Colours are sRGB hex.
// Ground colours are indexed by ground class (see src/scene.mjs G).
// Wall/roof palettes are indexed by building kind: 0 generic, 1 residential, 2 office, 3 industrial, 4 civic, 5 canopy, 6 roof prop.

const GROUND_DAY = {
  0: '#d3cfc5', 1: '#7d9c52', 2: '#5e7f3e', 3: '#d8c9a0', 4: '#2f5d6e', 5: '#cfc8b8', 6: '#4a4b4f', 7: '#c2beb4',
  8: '#6f6458', 9: '#8b7358', 10: '#eeeeea', 11: '#55565a', 12: '#6e9a4c', 13: '#c9bb98', 14: '#8f8d88',
};

const WALLS = [
  ['#c9c4b8', '#b9b2a4', '#d8d3c8', '#a8a399', '#e2ddd2', '#bcb6aa', '#cfc9bb', '#9f9a91'],
  ['#d8cfc0', '#c79c80', '#e6dfd2', '#b58468', '#d9c7a4', '#a9b8c4', '#c9d2c0', '#e2d0c8'],
  ['#9aa6b0', '#a8b0b6', '#8c969e', '#b8bec2', '#7f8b95', '#c2c6c8', '#a39d92', '#8e9aa6'],
  ['#b4b0a8', '#a39f97', '#c2beb4', '#8f8b84', '#b9b3a6', '#9a958c', '#c8c2b6', '#a7a39b'],
  ['#d9cdb0', '#cbbd9a', '#e2d8c0', '#bfae8c', '#d4c4a2', '#c8b48e', '#e0d4b6', '#b9a888'],
  ['#9a9690', '#a09c96', '#8e8a84', '#a8a49e', '#9a9690', '#a09c96', '#8e8a84', '#a8a49e'],
  ['#b9b6b0', '#d4d2cc', '#8f8c86', '#c9c6be', '#a8a59f', '#dcdad4', '#9a978f', '#c2bfb8'],
];
const ROOFS = [
  ['#8e8b85', '#9f9b93', '#7d7b77', '#aaa59b', '#878580', '#b4b0a6', '#94918a', '#a39f96'],
  ['#8d5a48', '#6f6258', '#9c8670', '#5e544e', '#7a4a3c', '#8a8278', '#6b5d52', '#a07c64'],
  ['#7c8288', '#8e9296', '#6e7378', '#a0a3a5', '#858a8e', '#979b9e', '#73787c', '#a9abac'],
  ['#8c8c88', '#7a7f7b', '#9a9a95', '#6f706c', '#8a8d88', '#a4a49e', '#7f817c', '#959690'],
  ['#6f8a80', '#8f8068', '#7a6a58', '#859a90', '#6a7f76', '#958670', '#7e6e5c', '#8aa096'],
  ['#7c8a96', '#82909a', '#768490', '#8896a0', '#7c8a96', '#82909a', '#768490', '#8896a0'],
  ['#cfcdc6', '#a6a39c', '#8f8c86', '#dcdad3', '#b8b5ae', '#c4c1ba', '#9c9992', '#e2e0da'],
];

export const STYLES = {
  day: {
    label: 'Day',
    background: '#e9e6df',
    sky: ['#8fb6dc', '#e6edf2'],
    sun: { color: '#fff1dc', intensity: 3.8, elevation: 46, azimuth: 215 },
    hemi: { sky: '#e4e8ec', ground: '#867a66', intensity: 0.62 },
    ground: GROUND_DAY,
    walls: WALLS,
    roofs: ROOFS,
    glass: '#3a4c5a',
    skyRefl: '#b8cde0',
    lit: 0,
    snow: 0,
    trees: ['#4f7a35', '#5f8a3c', '#3f6a2c', '#6f9445'],
    slab: ['#8a7a66', '#6e604f'],
  },
  dusk: {
    label: 'Golden hour',
    background: '#ebe3d8',
    sky: ['#c9b8c8', '#f3dcc0'],
    sun: { color: '#ffe1c2', intensity: 3.2, elevation: 24, azimuth: 250 },
    hemi: { sky: '#d3d6de', ground: '#6e665e', intensity: 0.85 },
    ground: GROUND_DAY,
    walls: WALLS,
    roofs: ROOFS,
    glass: '#4a4646',
    skyRefl: '#f0c89a',
    lit: 0.12,
    snow: 0,
    trees: ['#56703a', '#667c40', '#45602e', '#748a48'],
    slab: ['#8a7a66', '#6e604f'],
  },
  night: {
    label: 'Night',
    background: '#0f1115',
    sky: ['#0b1424', '#1a2436'],
    sun: { color: '#9fb4dd', intensity: 0.4, elevation: 55, azimuth: 160 },
    hemi: { sky: '#4a5670', ground: '#1c1c1e', intensity: 0.75 },
    ground: GROUND_DAY,
    walls: WALLS,
    roofs: ROOFS,
    glass: '#141a22',
    skyRefl: '#1e2838',
    lit: 1,
    snow: 0,
    trees: ['#2f4a26', '#365428', '#27401f', '#3c5a2c'],
    slab: ['#4a4038', '#3a322c'],
  },
  snow: {
    label: 'Snow',
    background: '#e6e9ec',
    sky: ['#c9d4de', '#eef1f4'],
    sun: { color: '#f4f6ff', intensity: 2.3, elevation: 30, azimuth: 200 },
    hemi: { sky: '#e6ebf0', ground: '#b8bcc0', intensity: 0.8 },
    ground: { ...GROUND_DAY, 0: '#eef1f4', 1: '#f2f4f6', 2: '#e8ecef', 3: '#eceef0', 4: '#5f7f8e', 5: '#e4e8ec', 7: '#e3e7ea', 9: '#d9dde1', 12: '#f4f6f8', 13: '#e6e9ec', 14: '#c9ccd0', 6: '#6a6c70', 11: '#8a8c90' },
    walls: WALLS,
    roofs: ROOFS.map((r) => r.map(() => '#f1f3f5')),
    glass: '#3c4c58',
    skyRefl: '#d6dee6',
    lit: 0.05,
    snow: 1,
    trees: ['#4a6448', '#55704f', '#3e5a3e', '#5e7858'],
    slab: ['#9a8c80', '#7d7064'],
  },
};

export const CAR_PALETTE = ['#f2f2f0', '#c9ccd0', '#2a2c30', '#7d8288', '#9e2b25', '#2b4a7a', '#e8e4da', '#3c3f44', '#b8b2a4', '#5a6a5c'];
