// Shared bits for the home page and the map page.
export const MAPS = window.CITYDIORAMA_MAPS || '../maps';

const STRINGS = {
  en: {
    allMaps: 'All maps', flyOver: 'Fly over', stop: 'Stop', poster: 'Poster', share: 'Share', copied: 'Link copied',
    posterWorking: 'Making the poster…', posterDone: 'Poster saved', notFound: 'Map not found', live: 'Live', snow: 'Snow', pixel: 'Pixel', real: 'Real',
    time: 'Time', home: 'Whole map', rotate: 'Rotate (Q / E)', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
    heroTitle: 'Any city,<br>in pixels.', heroSub: 'Detailed pixel-art city models built from open map data. Drag, zoom down to single windows, and watch it turn from day to night with your clock.',
    enter: 'Enter', allCities: 'All cities', wallTitle: 'Cities', wallSub: 'Every map follows your local time.',
    makeTitle: 'Make your own', makeSub: 'Pick a place or a bounding box. It all runs on your own machine.',
    cnLive: 'Cities in China · live 3D', buildings: 'buildings', source: 'Source',
    sandbox: 'City sandbox', osmDerived: 'Built from OpenStreetMap', notToScale: 'Illustrative, not a survey',
    statCars: 'Vehicles', unitCars: '', simulated: 'simulated', statSpeed: 'Avg speed', statJam: 'Congestion', statJammed: 'Slow roads',
    unitRoads: '', inView: 'in view', worldState: 'World state', worldControl: 'World controls', collapse: 'Collapse',
    dayBtn: 'Day', duskBtn: 'Dusk', nightBtn: 'Night', weather: 'Weather', wClear: 'Clear', wCloudy: 'Cloudy', wRain: 'Rain',
    wStorm: 'Storm', wSnow: 'Snow', wFog: 'Fog', lighting: 'Lights', auto: 'Auto', on: 'On', off: 'Off', layers: 'Layers',
    lTraffic: 'Traffic', lLabels: 'Landmarks', lLights: 'Night lights', lWeather: 'Weather', lTrees: 'Trees', labelDensity: 'Labels',
    dFew: 'Few', dNormal: 'Normal', dAll: 'All', look: 'Look', currentPeriod: 'Current period', playPause: 'Play / pause',
    hint: 'Drag to move · right-drag or Shift-drag to orbit · scroll to zoom · click a building or a label.',
  },
  zh: {
    allMaps: '全部地图', flyOver: '飞越', stop: '停止', poster: '海报', share: '分享', copied: '链接已复制',
    posterWorking: '正在生成海报…', posterDone: '海报已保存', notFound: '没有这张地图', live: '实时', snow: '下雪', pixel: '像素', real: '写实',
    time: '时间', home: '全景', rotate: '旋转（Q / E）', zoomIn: '放大', zoomOut: '缩小',
    heroTitle: '把城市<br>做成像素沙盘', heroSub: '用开放地图数据搭出的精细像素城市。拖动、放大到每一扇窗，跟着你的时钟从白天走到夜晚。',
    enter: '进入', allCities: '全部城市', wallTitle: '城市', wallSub: '每一座都跟着你的当地时间变化。',
    makeTitle: '做一座自己的', makeSub: '选一个地名或一块范围，全部在你自己的电脑上生成。',
    cnLive: '国内城市 · 实时 3D', buildings: '栋楼', source: '源码',
    sandbox: '城市沙盘', osmDerived: 'OSM 数据派生', notToScale: '示意比例 · 非精确地图',
    statCars: '当前车流', unitCars: '辆', simulated: '模拟车流', statSpeed: '平均车速', statJam: '拥堵指数', statJammed: '拥堵路段',
    unitRoads: '条', inView: '视野内', worldState: 'World state', worldControl: '世界控制', collapse: '收起',
    dayBtn: '白天', duskBtn: '黄昏', nightBtn: '夜晚', weather: '天气', wClear: '晴朗', wCloudy: '多云', wRain: '下雨',
    wStorm: '暴雨', wSnow: '下雪', wFog: '雾天', lighting: '灯光', auto: '自动', on: '开启', off: '关闭', layers: '图层',
    lTraffic: '车流', lLabels: '地标标注', lLights: '夜景灯光', lWeather: '天气特效', lTrees: '树木', labelDensity: '标签密度',
    dFew: '精简', dNormal: '标准', dAll: '全部', look: '画面', currentPeriod: 'Current period', playPause: '播放 / 暂停',
    hint: '拖动平移 · 右键或 Shift 拖动旋转 · 滚轮缩放 · 点击建筑或标签查看。',
  },
};
export const LANG = (navigator.language || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
export const ZH = LANG === 'zh';
export const t = (k) => STRINGS[LANG][k] ?? STRINGS.en[k] ?? k;

export function applyI18n(root = document) {
  document.documentElement.lang = ZH ? 'zh-CN' : 'en';
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.dataset.i18nHtml);
  for (const el of root.querySelectorAll('[data-i18n-title]')) { el.title = t(el.dataset.i18nTitle); el.setAttribute('aria-label', el.title); }
}

export function localized(meta, key) {
  return (ZH && meta[`${key}_zh`]) || meta[key] || '';
}

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// GSAP is loaded from a CDN; everything still works (without animation) if it is missing.
export const gsap = window.gsap || null;
