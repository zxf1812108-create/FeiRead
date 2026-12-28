import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { zipSync, strToU8 } from 'fflate';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'public', 'feiread-guide-01-upfirst.docx');

// ---------------------------------------------------------------------------
// Images (all 1376x768)
// ---------------------------------------------------------------------------

const IMAGES = [
  {
    rId: 'rId10',
    mediaName: 'img1.jpg',
    file: 'src/assets/images/feiread_upfirst_scene_1798150069842.jpg',
    title: 'FeiRead Up First Listening Scene',
    w: 1376,
    h: 768,
    cx: 5580000,
  },
  {
    rId: 'rId11',
    mediaName: 'img2.jpg',
    file: 'src/assets/images/guide01_subscribe_flow_1798224207919.jpg',
    title: 'Subscribe Flow Three Steps',
    w: 1376,
    h: 768,
    cx: 5580000,
  },
  {
    rId: 'rId12',
    mediaName: 'img3.jpg',
    file: 'src/assets/images/guide01_align_timeline_1798224207152.jpg',
    title: 'Align Snap Back Timeline',
    w: 1376,
    h: 768,
    cx: 5580000,
  },
  {
    rId: 'rId13',
    mediaName: 'img4.jpg',
    file: 'src/assets/images/guide01_anchor_guards_1798224208857.jpg',
    title: 'Three Anchor Safety Guards',
    w: 1376,
    h: 768,
    cx: 5400000,
  },
  {
    rId: 'rId14',
    mediaName: 'img5.jpg',
    file: 'src/assets/images/guide01_silence_snap_1798224221517.jpg',
    title: 'Silence Boundary Snap',
    w: 1376,
    h: 768,
    cx: 5300000,
  },
];

// ---------------------------------------------------------------------------
// Palette (FeiRead warm paper editorial theme)
// ---------------------------------------------------------------------------

const C = {
  ink: '222220',
  text: '333330',
  textSec: '4F4E49',
  muted: '767570',
  terracotta: '8C5E44',
  paper: 'F3F2EE',
  card: 'F7F6F2',
  sand: 'E4DFD4',
  bar: 'ECEBE6',
  border: 'DDDCD5',
  borderStrong: 'B5B3AA',
  white: 'FFFFFF',
};

const FONT_EA = 'Microsoft YaHei';
const FONT_ASCII = 'Microsoft YaHei';

// Page geometry: A4 portrait (11906 x 16838 twips), usable width = 9386 twips
const CONTENT_W = 9386;

// ---------------------------------------------------------------------------
// XML helpers
// ---------------------------------------------------------------------------

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function rPr({
  size = 21, // half-points (21 = 10.5pt)
  color = C.text,
  bold = false,
  italic = false,
  highlight = null,
  shd = null,
  font = FONT_EA,
  ascii = FONT_ASCII,
} = {}) {
  const intSz = Math.round(size);
  const parts = [
    `<w:rFonts w:ascii="${esc(ascii)}" w:hAnsi="${esc(ascii)}" w:eastAsia="${esc(font)}" w:cs="${esc(font)}"/>`,
    bold ? '<w:b/><w:bCs/>' : '',
    italic ? '<w:i/><w:iCs/>' : '',
    `<w:color w:val="${color}"/>`,
    `<w:sz w:val="${intSz}"/><w:szCs w:val="${intSz}"/>`,
    highlight ? `<w:highlight w:val="${highlight}"/>` : '',
    shd ? `<w:shd w:val="clear" w:color="auto" w:fill="${shd}"/>` : '',
  ];
  return `<w:rPr>${parts.join('')}</w:rPr>`;
}

function run(text, opts = {}) {
  const preserve = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : '';
  return `<w:r>${rPr(opts)}<w:t${preserve}>${esc(text)}</w:t></w:r>`;
}

// Inline keycap chip look (e.g. 【对齐】 or shaded button name)
function key(label) {
  return run(` ${label} `, {
    size: 19,
    bold: true,
    color: C.ink,
    shd: C.sand,
  });
}

function para(runsXml, opts = {}) {
  const {
    align = 'left',
    before = 0,
    after = 120,
    line = 370, // ~1.54x spacing in auto lineRule (240 = 1x)
    lineRule = 'auto',
    keepNext = false,
    keepLines = false,
    indentLeft = 0,
    indentFirst = 0,
    indentHanging = 0,
    borders = '',
    shading = '',
  } = opts;

  const indAttrs = [];
  if (indentLeft) indAttrs.push(`w:left="${indentLeft}"`);
  if (indentFirst) indAttrs.push(`w:firstLine="${indentFirst}"`);
  if (indentHanging) indAttrs.push(`w:hanging="${indentHanging}"`);
  const indXml = indAttrs.length ? `<w:ind ${indAttrs.join(' ')}/>` : '';

  const pPr = `<w:pPr>` +
    `<w:jc w:val="${align}"/>` +
    `<w:spacing w:before="${before}" w:after="${after}" w:line="${line}" w:lineRule="${lineRule}"/>` +
    indXml +
    (keepNext ? '<w:keepNext/>' : '') +
    (keepLines ? '<w:keepLines/>' : '') +
    borders +
    shading +
    `</w:pPr>`;

  return `<w:p>${pPr}${runsXml}</w:p>`;
}

function bodyText(contentOrRuns, opts = {}) {
  const inner = Array.isArray(contentOrRuns)
    ? contentOrRuns.join('')
    : typeof contentOrRuns === 'string'
      ? run(contentOrRuns)
      : '';
  return para(inner, { after: 120, line: 380, ...opts });
}

function h1(title) {
  return para(run(title, { size: 30, bold: true, color: C.ink }), {
    before: 340,
    after: 150,
    line: 320,
    keepNext: true,
    borders: `<w:pBdr><w:bottom w:val="single" w:sz="10" w:space="6" w:color="${C.borderStrong}"/></w:pBdr>`,
  });
}

function h2(title) {
  return para(run(title, { size: 24, bold: true, color: C.text }), {
    before: 240,
    after: 90,
    line: 320,
    keepNext: true,
  });
}

function bullet(runs, { after = 80, indentLeft = 360, bulletChar = '•' } = {}) {
  const inner = Array.isArray(runs) ? runs.join('') : run(runs);
  return para(
    run(`${bulletChar}  `, { color: C.muted, bold: true, size: 20 }) + inner,
    {
      after,
      line: 365,
      indentLeft,
      indentHanging: 220,
    }
  );
}

function numberedItem(num, runs, { after = 95 } = {}) {
  const inner = Array.isArray(runs) ? runs.join('') : run(runs);
  return para(
    run(`${num}. `, { color: C.ink, bold: true, size: 21 }) + inner,
    {
      after,
      line: 375,
      indentLeft: 380,
      indentHanging: 300,
    }
  );
}

function spacer(heightTwips = 100) {
  return para(run('', { size: 4 }), { before: 0, after: heightTwips, line: 120, lineRule: 'exact' });
}

function pageBreak() {
  return `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`;
}

// Styled callout box via single-cell table
function callout(title, paragraphs, { accent = C.text, bg = C.paper, borderColor = C.border } = {}) {
  const bodyXml = [
    title
      ? para(run(title, { size: 21, bold: true, color: accent === C.terracotta ? C.terracotta : C.ink }), {
          before: 0,
          after: 70,
          line: 320,
        })
      : '',
    ...paragraphs.map((pRuns, i) =>
      para(Array.isArray(pRuns) ? pRuns.join('') : run(pRuns), {
        before: 0,
        after: i === paragraphs.length - 1 ? 0 : 75,
        line: 360,
      })
    ),
  ].join('');

  return `<w:tbl>` +
    `<w:tblPr>` +
    `<w:tblW w:w="${CONTENT_W}" w:type="dxa"/>` +
    `<w:tblLayout w:type="fixed"/>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>` +
    `<w:left w:val="single" w:sz="24" w:space="0" w:color="${accent}"/>` +
    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>` +
    `<w:right w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>` +
    `</w:tblBorders>` +
    `<w:tblCellMar>` +
    `<w:top w:w="150" w:type="dxa"/><w:left w:w="220" w:type="dxa"/>` +
    `<w:bottom w:w="150" w:type="dxa"/><w:right w:w="200" w:type="dxa"/>` +
    `</w:tblCellMar>` +
    `</w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="${CONTENT_W}"/></w:tblGrid>` +
    `<w:tr><w:trPr><w:cantSplit/></w:trPr>` +
    `<w:tc><w:tcPr><w:tcW w:w="${CONTENT_W}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="${bg}"/></w:tcPr>` +
    bodyXml +
    `</w:tc></w:tr></w:tbl>` +
    spacer(120);
}

// Clean styled table
function dataTable(colWidths, headers, rows) {
  const totalW = colWidths.reduce((a, b) => a + b, 0);
  const gridXml = colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');

  const headerRow = headers
    ? `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>` +
      headers
        .map(
          (h, idx) =>
            `<w:tc><w:tcPr><w:tcW w:w="${colWidths[idx]}" w:type="dxa"/>` +
            `<w:shd w:val="clear" w:color="auto" w:fill="${C.bar}"/>` +
            `<w:vAlign w:val="center"/></w:tcPr>` +
            para(run(h, { size: 19, bold: true, color: C.ink }), { before: 0, after: 0, line: 300 }) +
            `</w:tc>`
        )
        .join('') +
      `</w:tr>`
    : '';

  const bodyRows = rows
    .map((cells, rIdx) => {
      const fill = rIdx % 2 === 1 ? C.card : C.white;
      return `<w:tr><w:trPr><w:cantSplit/></w:trPr>` +
        cells
          .map((cellContent, cIdx) => {
            const inner = Array.isArray(cellContent) ? cellContent.join('') : run(cellContent, { size: 20 });
            return `<w:tc><w:tcPr><w:tcW w:w="${colWidths[cIdx]}" w:type="dxa"/>` +
              `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` +
              `<w:vAlign w:val="center"/></w:tcPr>` +
              para(inner, { before: 0, after: 0, line: 330 }) +
              `</w:tc>`;
          })
          .join('') +
        `</w:tr>`;
    })
    .join('');

  return `<w:tbl>` +
    `<w:tblPr>` +
    `<w:tblW w:w="${totalW}" w:type="dxa"/>` +
    `<w:tblLayout w:type="fixed"/>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="6" w:space="0" w:color="${C.borderStrong}"/>` +
    `<w:bottom w:val="single" w:sz="6" w:space="0" w:color="${C.borderStrong}"/>` +
    `<w:left w:val="none"/><w:right w:val="none"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="${C.border}"/>` +
    `<w:insideV w:val="none"/>` +
    `</w:tblBorders>` +
    `<w:tblCellMar>` +
    `<w:top w:w="110" w:type="dxa"/><w:left w:w="140" w:type="dxa"/>` +
    `<w:bottom w:w="110" w:type="dxa"/><w:right w:w="140" w:type="dxa"/>` +
    `</w:tblCellMar>` +
    `</w:tblPr>` +
    `<w:tblGrid>${gridXml}</w:tblGrid>` +
    headerRow +
    bodyRows +
    `</w:tbl>` +
    spacer(120);
}

// Visual mock of FeiRead's actual inline bottom audio playback bar
function audioBarMock() {
  const cols = [1500, 1500, 1500, 1500, 1786, 1600]; // sums to 9386
  const labels = [
    { txt: '-10s', bg: C.card, fg: C.text, bold: false },
    { txt: '上句', bg: C.card, fg: C.text, bold: false },
    { txt: '下句', bg: C.card, fg: C.text, bold: false },
    { txt: '+30s', bg: C.card, fg: C.text, bold: false },
    { txt: '对齐', bg: C.text, fg: C.card, bold: true },
    { txt: '32%', bg: C.bar, fg: C.muted, bold: true },
  ];
  const cellsXml = labels
    .map(
      (b, idx) =>
        `<w:tc><w:tcPr>` +
        `<w:tcW w:w="${cols[idx]}" w:type="dxa"/>` +
        `<w:shd w:val="clear" w:color="auto" w:fill="${b.bg}"/>` +
        `<w:vAlign w:val="center"/>` +
        `<w:tcBorders>` +
        `<w:top w:val="single" w:sz="16" w:space="0" w:color="${C.bar}"/>` +
        `<w:bottom w:val="single" w:sz="16" w:space="0" w:color="${C.bar}"/>` +
        `<w:left w:val="single" w:sz="12" w:space="0" w:color="${C.bar}"/>` +
        `<w:right w:val="single" w:sz="12" w:space="0" w:color="${C.bar}"/>` +
        `</w:tcBorders>` +
        `</w:tcPr>` +
        para(run(b.txt, { size: 22, bold: b.bold, color: b.fg }), {
          align: 'center',
          before: 0,
          after: 0,
          line: 300,
        }) +
        `</w:tc>`
    )
    .join('');

  return `<w:tbl>` +
    `<w:tblPr>` +
    `<w:tblW w:w="${CONTENT_W}" w:type="dxa"/>` +
    `<w:tblLayout w:type="fixed"/>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="8" w:space="0" w:color="${C.border}"/>` +
    `<w:bottom w:val="single" w:sz="8" w:space="0" w:color="${C.border}"/>` +
    `<w:left w:val="single" w:sz="8" w:space="0" w:color="${C.border}"/>` +
    `<w:right w:val="single" w:sz="8" w:space="0" w:color="${C.border}"/>` +
    `</w:tblBorders>` +
    `<w:tblCellMar>` +
    `<w:top w:w="130" w:type="dxa"/><w:left w:w="60" w:type="dxa"/>` +
    `<w:bottom w:w="130" w:type="dxa"/><w:right w:w="60" w:type="dxa"/>` +
    `</w:tblCellMar>` +
    `</w:tblPr>` +
    `<w:tblGrid>${cols.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>` +
    `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cellsXml}</w:tr>` +
    `</w:tbl>` +
    para(run('示意图：播放时阅读界面底部自动切换为五个纯文字控制键，右侧为当前阅读进度；深色高亮的「对齐」是最核心的救场键。', { size: 18, color: C.muted }), {
      align: 'center',
      before: 70,
      after: 160,
      line: 270,
    });
}

// Inline DrawingML image block + caption
let nextDocPrId = 1;
function figure(imgId, captionText) {
  const img = IMAGES.find((x) => x.rId === imgId);
  if (!img) throw new Error(`Unknown image: ${imgId}`);
  const cx = img.cx;
  const cy = Math.round((cx * img.h) / img.w);
  const id = nextDocPrId++;

  const drawing =
    `<w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${id}" name="${esc(img.title)}" descr="${esc(captionText)}"/>` +
    `<wp:cNvGraphicFramePr>` +
    `<a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>` +
    `</wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr>` +
    `<pic:cNvPr id="${id}" name="${esc(img.mediaName)}"/>` +
    `<pic:cNvPicPr/>` +
    `</pic:nvPicPr>` +
    `<pic:blipFill>` +
    `<a:blip r:embed="${img.rId}"/>` +
    `<a:stretch><a:fillRect/></a:stretch>` +
    `</pic:blipFill>` +
    `<pic:spPr>` +
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `<a:ln w="9525"><a:solidFill><a:srgbClr val="${C.border}"/></a:solidFill></a:ln>` +
    `</pic:spPr>` +
    `</pic:pic>` +
    `</a:graphicData>` +
    `</a:graphic>` +
    `</wp:inline>` +
    `</w:drawing>`;

  return (
    para(`<w:r>${drawing}</w:r>`, {
      align: 'center',
      before: 110,
      after: 60,
      line: 240,
      keepNext: true,
    }) +
    para(run(captionText, { size: 18, color: C.muted }), {
      align: 'center',
      before: 0,
      after: 180,
      line: 280,
    })
  );
}

// ---------------------------------------------------------------------------
// Document content (Article #1: Up First & Alignment)
// ---------------------------------------------------------------------------

const docBody = [
  // Cover / Header Banner
  para(run('飞读 FeiRead 分篇使用指南  ·  第 1 篇', { size: 18, bold: true, color: C.muted }), {
    before: 20,
    after: 110,
    line: 280,
    borders: `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="6" w:color="${C.border}"/></w:pBdr>`,
  }),

  para(run('以 Up First 为例：', { size: 40, bold: true, color: C.ink }), {
    before: 180,
    after: 40,
    line: 440,
  }),
  para(run('订阅加入目录、边听边看与「对齐」实战指南', { size: 38, bold: true, color: C.ink }), {
    before: 0,
    after: 140,
    line: 460,
  }),
  para(
    run(
      '一步步带你把 NPR 晨间新闻播客 Up First 放进飞读目录，掌握边听边看的极简操作，并彻底讲透「对齐」的核心价值、实现原理与高频用法。',
      { size: 22, color: C.textSec }
    ),
    { before: 0, after: 160, line: 380 }
  ),

  // Metadata strip table
  dataTable(
    [2346, 2346, 2346, 2348],
    null,
    [
      [
        [run('适用软件：', { size: 18, color: C.muted }), run('飞读 FeiRead', { size: 18, bold: true, color: C.text })],
        [run('示范节目：', { size: 18, color: C.muted }), run('NPR Up First', { size: 18, bold: true, color: C.text })],
        [run('预计阅读：', { size: 18, color: C.muted }), run('约 5 分钟', { size: 18, bold: true, color: C.text })],
        [run('系列定位：', { size: 18, color: C.muted }), run('第 1 篇 / 听读入门', { size: 18, bold: true, color: C.text })],
      ],
    ]
  ),

  figure('rId10', '图 1：在飞读里，一杯晨间咖啡配上一期 Up First，就能安静地边听播客、边看文稿、随手查词。'),

  callout(
    '本篇你会学会这三件事',
    [
      [run('1. 订阅入夹：', { bold: true }), run('不用找 RSS 地址、不用登录，在设置里勾选一次即可自动拉取 Up First 的文稿与音频，并在目录里自动建夹整理好。')],
      [run('2. 边听边看：', { bold: true }), run('点开最新一期，轻点屏幕中央就能播/停，学会底部五个极简纯文字控制键的顺手用法。')],
      [run('3. 走神不慌（本篇重点）：', { bold: true }), run('彻底理解「随翻页自动记锚点 + 走神点一下对齐拉回本页开头」的核心逻辑，以后听播客再也不用反复拖进度条盲找。')],
    ],
    { accent: C.text, bg: C.paper }
  ),

  // Section 1
  h1('一、为什么先用 Up First 来入门？'),
  bodyText([
    run('第一次体验飞读的「边听边看」功能，'),
    run('Up First', { bold: true }),
    run(' 是最省心、最见效的示范节目：它每天更新、时长克制、英语发音清晰，而且飞读已经内置了它的官方订阅源与逐字稿抓取策略，勾选即用。'),
  ]),

  dataTable(
    [2400, 6986],
    ['项目', '说明'],
    [
      [[run('节目名称', { bold: true, size: 20 })], 'Up First（副标题：NPR 每日晨间新闻）'],
      [[run('单期时长', { bold: true, size: 20 })], '约 15 分钟，适合通勤、早餐或午休完整听完一期'],
      [[run('内容特点', { bold: true, size: 20 })], '涵盖当天最重要的 3 条国际与美国新闻，用词地道、句式标准，非常适合练听力和精读'],
      [[run('文稿与音频', { bold: true, size: 20 })], '飞读会同时抓取官方逐字稿与对应音频，并自动按发布日期倒序排列进专属目录'],
    ]
  ),

  // Section 2
  h1('二、三步把 Up First 加入飞读目录'),
  bodyText('整个过程不到 30 秒，而且一次配置好之后，飞读以后每隔 6 小时都会自动静默检查更新。'),

  figure('rId11', '图 2：从「设置 → 抓取 → 播客」勾选节目，到目录自动建夹显示耳机图标，再到打开正文轻点中央开始听读。'),

  numberedItem(1, [
    run('打开飞读目录界面，点击底部工具栏最右侧的'),
    key('设置'),
    run('（齿轮图标），顶部切换到'),
    key('抓取'),
    run('标签页，再在二级标签中选择'),
    key('播客'),
    run('。'),
  ]),
  numberedItem(2, [
    run('在下方精选播客列表中找到 '),
    run('Up First（NPR 每日晨间新闻 · 约15分钟）', { bold: true }),
    run('，直接勾选它。列表也支持长按拖动调整显示顺序。'),
  ]),
  numberedItem(3, [
    run('按自己的流量与阅读习惯确认上方几个开关后，点击'),
    key('立即更新'),
    run('。飞读就会开始同步最新期数的逐字稿与音频，并自动在目录中建好名为 '),
    run('Up First', { bold: true }),
    run(' 的文件夹。'),
  ]),

  h2('推荐的抓取参数设置'),
  dataTable(
    [2650, 2100, 4636],
    ['设置项', '入门推荐', '作用说明'],
    [
      [[run('抓取范围', { bold: true, size: 20 })], '近一周', '只抓最近几天的新节目，避免初次开启时一次拉入过多旧期数。'],
      [[run('每次抓取最近', { bold: true, size: 20 })], '3～5 期', '控制每次更新抓几期，既保证有内容听，又清爽省空间。'],
      [[run('最多保留期数', { bold: true, size: 20 })], '10 期左右', '超出后自动把较旧期数移入回收站并删除音频；正在阅读或已加书签的期数会自动保护。'],
      [[run('仅在 Wi-Fi 下自动下载音频', { bold: true, size: 20 })], '开启', '保护手机流量，连上 Wi-Fi 时自动在后台缓存音频。'],
      [[run('自动清除已读完文档', { bold: true, size: 20 })], '按需开启', '刷新时自动清理已读完的期数（已加书签与正在阅读的期数同样受保护）。'],
    ]
  ),

  callout(
    '小贴士：刚发布那一刻如果只有音频、还没看到文稿？',
    [
      [run('少数播客是音频先上线、官方逐字稿晚几小时才补齐。遇到这种情况时，飞读不会误判成“跳过不要”，而是会自动把它记为'), run('待重试', { bold: true }), run('。等过一会儿回到「设置 → 抓取 → 播客」再点一次'), key('立即更新'), run('（或等 6 小时自动检查），就会自动补抓回来，并且严格按原发布日期排到正确位置，不会乱序。')],
    ],
    { accent: C.muted, bg: C.card }
  ),

  pageBreak(),

  // Section 3
  h1('三、打开文章，开始边听边看'),
  numberedItem(1, [
    run('回到目录界面，展开 '),
    run('Up First', { bold: true }),
    run(' 文件夹。你会看到每一期标题旁都带着一个小小的'),
    run('耳机图标', { bold: true }),
    run('——这说明音频已经与这篇文章绑定就绪，随时可以开听。'),
  ]),
  numberedItem(2, [
    run('点开最新一期文章（例如 '),
    run('1224-Morning News Brief', { italic: true, color: C.textSec }),
    run('），进入全屏专注阅读界面。'),
  ]),
  numberedItem(3, [
    run('轻轻点一下'),
    run('屏幕中央', { bold: true }),
    run('，音频立刻开始播放；再点一次屏幕中央即刻暂停。'),
  ]),
  numberedItem(4, [
    run('音频播放后，底部工具栏会自动切换为下面这 '),
    run('5 个纯文字控制键', { bold: true }),
    run('，安静克制、不用担心误触花哨图标：'),
  ]),

  audioBarMock(),

  dataTable(
    [1550, 7836],
    ['按键', '作用与使用场景'],
    [
      [[key('-10s')], '向后倒退 10 秒，并轻吸到附近句首。某句话没听清、想立刻重听一遍时最顺手。'],
      [[key('上句')], '离线识别句子边界，一键跳回上一句开头。用来做精听、跟读模仿特别好用。'],
      [[key('下句')], '跳过当前这句话，直接听下一句开头。'],
      [[key('+30s')], '向前快进 30 秒。用来跳过播客片头的赞助商广告或寒暄口播。'],
      [[key('对齐')], [run('本篇最核心的按键！', { bold: true, color: C.terracotta }), run('当你走神发现音频已经播到当前页面后面去了，点一下它，音频立刻拉回到与本页开头对齐的进度并继续播放，屏幕会轻提示「已对齐到本页」。')]],
    ]
  ),

  bodyText([
    run('小细节：', { bold: true }),
    run('如果你开启了「口哨声控翻页」，只要音频正在播放，口哨翻页就会自动暂时让位关闭，避免播客声音误触发翻页；暂停或退出后恢复如常。'),
  ]),

  // Section 4 (THE CORE!)
  h1('四、重点：「对齐」的核心价值与工作原理'),

  h2('4.1  一句话看懂核心价值'),
  bodyText([
    run('边听播客边看文稿时，最常见的小烦恼不是“刚打开不会用”，而是'),
    run('听着听着走神了几十秒，回过神来眼睛还停在第 3 页，耳朵里的音频却已经播到第 4 页甚至更后面去了', { bold: true }),
    run('。如果用普通播客软件，你只能不停地往回拖进度条、一次次盲试“刚才到底念到哪一句”。'),
  ]),

  callout(
    '飞读「对齐」的核心逻辑',
    [
      [run('平时跟着听、'), run('每次随着播放进度自然翻页时', { bold: true }), run('，飞读会在后台默默记住一个个「翻页锚点」（这一页开头 ↔ 翻页那一刻的音频秒数）。当你走神发现音频已经超过当前页面内容时，'), run('只需要点一下「对齐」', { bold: true, color: C.terracotta }), run('，就能立刻把音频拉回到与当前页面开头内容对齐的进度！')],
    ],
    { accent: C.terracotta, bg: C.paper }
  ),

  figure('rId12', '图 3：场景还原——1、2、3、4 分别是随翻页记下的各页开头锚点。你停在第 3 页走神了，音频波形（暖棕色）已经跑到第 4 页；点一下「对齐」，音频直接按虚线箭头拉回到第 3 页开头锚点处。'),

  h2('4.2  平时积累：随翻页自动记住锚点 + 三重防污染护栏'),
  bodyText('你不需要专门停下来手动“打点”。只要音频正在播放，你顺着听的节奏读完一页、翻到下一页，飞读就会在后台自动尝试把「新一页开头的文字位置 ↔ 翻页那一刻的音频时间」存成一枚校准锚点。'),
  bodyText('你可能会担心：“如果我只是想往前/往后随手翻翻看某段话，会不会把锚点记歪？”飞读专门内置了三重防污染护栏：'),

  figure('rId13', '图 4：三重防污染护栏（从左到右）：停留时长门槛、正常语速校验、全局严格递增校验。'),

  bullet([
    run('停留时长门槛（左侧沙漏图标）：', { bold: true }),
    run('如果上一页停留不到 '),
    run('3 秒', { bold: true }),
    run('，说明你大概率只是在快速翻找，直接忽略不记录。'),
  ]),
  bullet([
    run('单页语速校验（中间仪表盘图标）：', { bold: true }),
    run('飞读会算出翻过这一页所对应的“说话速度”（并已按你当前的播放倍速自动换算）。如果快到或慢到违背人类正常朗读节奏，直接拦截不入库。'),
  ]),
  bullet([
    run('全局顺序校验（右侧递增阶梯图标）：', { bold: true }),
    run('新锚点必须落在前后已有锚点之间的合理速度区间里，确保整篇文章的锚点从头到尾严格递增、绝不互相打架。'),
  ]),

  h2('4.3  走神救场：点一下「对齐」，后台瞬间做了这 4 件事'),
  numberedItem(1, [
    run('锁定本页开头：', { bold: true }),
    run('找到当前屏幕上最干净的完整首句位置（会自动跳过说话人标签、空行或非朗读符号，不会卡在半句话里）。'),
  ]),
  numberedItem(2, [
    run('按优先级反推音频秒数：', { bold: true }),
    run('有字幕/Whisper 时间戳时优先用字幕；否则用你平时翻页与微调积累的锚点做分段线性插值；如果刚打开第一页还没锚点，就用离线语音权重曲线兜底。'),
  ]),
  numberedItem(3, [
    run('吸附自然停顿（Android 本地音频）：', { bold: true }),
    run('飞读还会探测目标秒数前后 '),
    run('±2.5 秒', { bold: true }),
    run(' 内最近的语音停顿（静音气口），把起播点轻轻挪到停顿处，尽量不把一个英文单词从中间劈开，听感非常自然。'),
  ]),
  numberedItem(4, [
    run('拉回并继续播放：', { bold: true }),
    run('立即将音频进度跳回计算好的位置并恢复播放，屏幕下方轻提示 '),
    run('已对齐到本页', { bold: true }),
    run('。'),
  ]),

  figure('rId14', '图 5：自然停顿（静音边界）吸附示意。当推算时间点恰好落在单词波形中间时，会自动微移到前方最近的安静气口处再开始播放。'),

  h2('4.4  三种定位依据的优先级（全程纯离线，不上传音频）'),
  dataTable(
    [2250, 1450, 5686],
    ['定位依据', '优先级', '什么时候生效 & 为什么准'],
    [
      [[run('字幕 / Whisper 精准锚点', { bold: true, size: 19 })], [run('最高（第 1 顺位）', { bold: true, size: 19 })], '文档自带字幕时间戳，或通过飞读「音频转文本」导入时自动生成。每隔几秒就有一个官方锚点，拉回几乎分毫不差。'],
      [[run('翻页锚点 + 微调校准', { bold: true, size: 19 })], [run('主力（第 2 顺位）', { bold: true, size: 19 })], '平时听 Up First 或普通有声书时自动积累。锚点越多，中间每一页算出来的秒数就越贴合这期节目的真实语速。'],
      [[run('语音权重估算', { bold: true, size: 19 })], [run('兜底（第 3 顺位）', { bold: true, size: 19 })], '还没翻过页就走神时使用。它不是傻傻按“字数均分”，而是自动剔除链接、代码块和说话人前缀（如 MICHAEL BARBARO:），中文按字、英文按音节，并结合数字、缩写和句末停顿来加权估算。'],
    ]
  ),

  // Section 5
  h1('五、实战演练：五个最高频的使用场景'),
  dataTable(
    [2550, 6836],
    ['你遇到的场景', '推荐做法（照着做就行）'],
    [
      [[run('听着听着走神了，音频已经播到当前页后面', { bold: true, size: 19 })], [run('不要去拖进度条。直接点底部最右侧的'), key('对齐'), run('，音频立刻拉回本页开头，继续安心听。')]],
      [[run('刚拉回，觉得还差一两句才对上', { bold: true, size: 19 })], [run('紧接着点一两次'), key('-10s'), run('、'), key('上句'), run('、'), key('下句'), run('或'), key('+30s'), run('微调到刚好的位置。'), run('飞读会自动记住这次微调', { bold: true }), run('，把它存成更准的新锚点，下次再点对齐就会一步到位！')]],
      [[run('节目开头有 30～60 秒广告，第一页还没锚点', { bold: true, size: 19 })], [run('先点一两次'), key('+30s'), run('跳过广告，用'), key('上句'), run(' / '), key('下句'), run('听到正题第一句，然后正常跟着听、翻过第一页，后面每一页的节奏就自动建立起来了。')]],
      [[run('想查一个生词，怕查词时音频继续跑', { bold: true, size: 19 })], [run('放心直接点单词查词典！打开查词、笔记、大纲或切到后台息屏时，飞读会'), run('自动暂停播放并保存当前进度', { bold: true }), run('；看完释义轻点屏幕中央接着听即可。')]],
      [[run('感觉以前误操作，锚点好像被记偏了', { bold: true, size: 19 })], [run('返回目录页，选中这篇 Up First 文章，点击底部工具栏的「回形针」图标（管理附加音频），点击'), key('重置校准'), run('即可清空旧锚点，从头重新积累。')]],
    ]
  ),

  // Section 6
  h1('六、一分钟速记卡 & 下篇预告'),
  callout(
    '记住这四句话，Up First 就能听得飞起',
    [
      [run('① 订阅：', { bold: true }), run('「设置 → 抓取 → 播客」勾选 Up First，点「立即更新」，目录自动建夹。')],
      [run('② 播停：', { bold: true }), run('展开目录点带耳机图标的文章，轻点屏幕中央即可播放或暂停。')],
      [run('③ 救场：', { bold: true }), run('平时顺着听、正常翻页，走神听过头时点一下「对齐」，一键拉回本页开头。')],
      [run('④ 精进：', { bold: true }), run('对齐后若差一两句，顺手按「上句/下句」微调，飞读会记住，越听越准。')],
    ],
    { accent: C.text, bg: C.paper }
  ),

  bodyText(
    [
      run('下篇预告：', { bold: true, color: C.muted }),
      run('后续分篇将陆续介绍离线 MDict 词典与 AI 翻译（含 Gemini / DeepSeek 配置）、本地文档与整本有声书导入、RSS 订阅管理、护眼排版与口哨翻页，以及坚果云与同 Wi-Fi 多端同步。', { color: C.muted }),
    ],
    { before: 80, after: 40, line: 360 }
  ),
];

// ---------------------------------------------------------------------------
// OOXML parts
// ---------------------------------------------------------------------------

const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

const documentRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
${IMAGES.map(
  (img) =>
    `  <Relationship Id="${img.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${img.mediaName}"/>`
).join('\n')}
</Relationships>`;

const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${FONT_ASCII}" w:hAnsi="${FONT_ASCII}" w:eastAsia="${FONT_EA}" w:cs="${FONT_EA}"/>
        <w:color w:val="${C.text}"/>
        <w:sz w:val="21"/><w:szCs w:val="21"/>
        <w:lang w:val="en-US" w:eastAsia="zh-CN"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="100" w:line="360" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
</w:styles>`;

const settingsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:zoom w:percent="100"/>
  <w:defaultTabStop w:val="420"/>
  <w:characterSpacingControl w:val="compressPunctuation"/>
</w:settings>`;

const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr>
      <w:jc w:val="right"/>
      <w:spacing w:before="0" w:after="60" w:line="240" w:lineRule="auto"/>
      <w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="${C.border}"/></w:pBdr>
    </w:pPr>
    <w:r>${rPr({ size: 17, color: C.muted })}<w:t>飞读 FeiRead 使用指南  ·  第 1 篇：Up First 边听边看与对齐</w:t></w:r>
  </w:p>
</w:hdr>`;

const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr>
      <w:jc w:val="center"/>
      <w:spacing w:before="60" w:after="0" w:line="240" w:lineRule="auto"/>
      <w:pBdr><w:top w:val="single" w:sz="4" w:space="4" w:color="${C.border}"/></w:pBdr>
    </w:pPr>
    <w:r>${rPr({ size: 17, color: C.muted })}<w:t xml:space="preserve">第 </w:t></w:r>
    <w:fldSimple w:instr=" PAGE "><w:r>${rPr({ size: 17, color: C.muted })}<w:t>1</w:t></w:r></w:fldSimple>
    <w:r>${rPr({ size: 17, color: C.muted })}<w:t xml:space="preserve"> 页  /  共 </w:t></w:r>
    <w:fldSimple w:instr=" NUMPAGES "><w:r>${rPr({ size: 17, color: C.muted })}<w:t>1</w:t></w:r></w:fldSimple>
    <w:r>${rPr({ size: 17, color: C.muted })}<w:t xml:space="preserve"> 页</w:t></w:r>
  </w:p>
</w:ftr>`;

const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:dcterms="http://purl.org/dc/terms/"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>飞读 FeiRead 使用指南（第 1 篇）：以 Up First 为例边听边看与「对齐」详解</dc:title>
  <dc:creator>飞读 FeiRead</dc:creator>
  <dc:subject>Up First 订阅、边听边看、翻页锚点与对齐原理实战</dc:subject>
  <dc:language>zh-CN</dc:language>
  <dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>
</cp:coreProperties>`;

const appXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>FeiRead Manual Generator</Application>
</Properties>`;

const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
${docBody.join('\n')}
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId3"/>
      <w:footerReference w:type="default" r:id="rId4"/>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1180" w:right="1260" w:bottom="1180" w:left="1260" w:header="600" w:footer="600" w:gutter="0"/>
      <w:titlePg/>
    </w:sectPr>
  </w:body>
</w:document>`;

// ---------------------------------------------------------------------------
// Pack DOCX
// ---------------------------------------------------------------------------

const zipEntries = {
  '[Content_Types].xml': [strToU8(contentTypesXml), { level: 6 }],
  '_rels/.rels': [strToU8(rootRelsXml), { level: 6 }],
  'docProps/core.xml': [strToU8(coreXml), { level: 6 }],
  'docProps/app.xml': [strToU8(appXml), { level: 6 }],
  'word/document.xml': [strToU8(documentXml), { level: 6 }],
  'word/_rels/document.xml.rels': [strToU8(documentRelsXml), { level: 6 }],
  'word/styles.xml': [strToU8(stylesXml), { level: 6 }],
  'word/settings.xml': [strToU8(settingsXml), { level: 6 }],
  'word/header1.xml': [strToU8(headerXml), { level: 6 }],
  'word/footer1.xml': [strToU8(footerXml), { level: 6 }],
};

for (const img of IMAGES) {
  const buf = fs.readFileSync(path.join(ROOT, img.file));
  zipEntries[`word/media/${img.mediaName}`] = [new Uint8Array(buf), { level: 0 }];
}

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
const zipped = zipSync(zipEntries);
fs.writeFileSync(OUT_FILE, zipped);

console.log(`Generated ${OUT_FILE} (${(zipped.byteLength / 1024).toFixed(1)} KB)`);
