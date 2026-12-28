import fs from 'node:fs';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';

const ROOT = process.cwd();
const IMG_DIR = path.join(ROOT, 'src', 'assets', 'images');
const OUT_PUBLIC = path.join(ROOT, 'public', 'feiread-manual.epub');

const COVER_JPG = 'feiread_manual_cover_1798150069487.jpg';
const SCENE_UPFIRST_JPG = 'feiread_upfirst_scene_1798150069842.jpg';
const SCENE_MODES_JPG = 'feiread_three_modes_1798150071542.jpg';
const SCENE_SYNC_JPG = 'feiread_sync_diagram_1798150072284.jpg';
const SCENE_TRANSLATE_JPG = 'feiread_translate_scene_1798150083031.jpg';
const SCENE_IMPORT_JPG = 'feiread_import_scene_1798150083064.jpg';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const FONT_STACK = `'Noto Sans SC','Source Han Sans SC','PingFang SC','Microsoft YaHei',sans-serif`;

// ---------------------------------------------------------------------------
// Razor-sharp Vector UI Screenshots & Diagrams (matching FeiRead CSS palette)
// Light palette: bg #F3F2EE, bar #ECEBE6, surface #F7F6F2, sel #E2E0D9,
//                border #DDDCD5, text #333330, muted #767570, selbar #E4DFD4
// ---------------------------------------------------------------------------

const svgTreeHome = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 680" width="390" height="680">
  <rect x="0" y="0" width="390" height="680" rx="28" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="2"/>
  <!-- Status bar -->
  <text x="26" y="30" font-family="${FONT_STACK}" font-size="12" font-weight="600" fill="#333330">08:15</text>
  <rect x="334" y="20" width="22" height="11" rx="3" fill="none" stroke="#333330" stroke-width="1.3"/>
  <rect x="336" y="22" width="15" height="7" rx="1.5" fill="#333330"/>
  <!-- Top header -->
  <text x="24" y="68" font-family="${FONT_STACK}" font-size="20" font-weight="600" fill="#333330">飞读</text>
  <text x="72" y="67" font-family="${FONT_STACK}" font-size="12" fill="#767570">目录</text>
  <circle cx="352" cy="61" r="14" fill="none" stroke="#DDDCD5" stroke-width="1.2"/>
  <circle cx="350" cy="59" r="5" fill="none" stroke="#767570" stroke-width="1.5"/>
  <line x1="354" y1="63" x2="358" y2="67" stroke="#767570" stroke-width="1.5" stroke-linecap="round"/>
  <line x1="20" y1="84" x2="370" y2="84" stroke="#DDDCD5" stroke-width="1"/>

  <!-- Inbox folder -->
  <g transform="translate(20,98)">
    <rect x="0" y="0" width="350" height="44" rx="10" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
    <text x="16" y="27" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#333330">收件箱</text>
    <text x="328" y="27" text-anchor="end" font-family="${FONT_STACK}" font-size="12" fill="#767570">2</text>
  </g>

  <!-- Up First folder (expanded & highlighted) -->
  <g transform="translate(20,154)">
    <rect x="0" y="0" width="350" height="44" rx="10" fill="#E2E0D9" stroke="#B5B3AA" stroke-width="1"/>
    <path d="M16 19 L21 25 L26 19" fill="none" stroke="#333330" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="36" y="27" font-family="${FONT_STACK}" font-size="14.5" font-weight="600" fill="#333330">Up First</text>
    <rect x="104" y="13" width="38" height="19" rx="5" fill="#F7F6F2" stroke="#CCCAC2" stroke-width="0.9"/>
    <text x="123" y="26" text-anchor="middle" font-family="${FONT_STACK}" font-size="10.5" fill="#767570">播客</text>
    <text x="328" y="27" text-anchor="end" font-family="${FONT_STACK}" font-size="12" fill="#767570">5</text>

    <!-- Episode 1 -->
    <rect x="14" y="54" width="336" height="58" rx="10" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
    <text x="28" y="79" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#333330">1224-Morning News Brief</text>
    <text x="28" y="99" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">已绑定音频 · 未读</text>
    <!-- Headphone icon -->
    <path d="M320 82 a7 7 0 0 1 14 0 v5 a2 2 0 0 1 -2 2 h-1 v-6 h3 M320 82 v5 a2 2 0 0 0 2 2 h1 v-6 h-3" fill="none" stroke="#333330" stroke-width="1.4" stroke-linecap="round"/>

    <!-- Episode 2 -->
    <rect x="14" y="120" width="336" height="58" rx="10" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
    <text x="28" y="145" font-family="${FONT_STACK}" font-size="13.5" font-weight="500" fill="#333330">1223-Winter Weather &amp; Policy</text>
    <text x="28" y="165" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">已绑定音频 · 阅读至 32%</text>
    <path d="M320 148 a7 7 0 0 1 14 0 v5 a2 2 0 0 1 -2 2 h-1 v-6 h3 M320 148 v5 a2 2 0 0 0 2 2 h1 v-6 h-3" fill="none" stroke="#333330" stroke-width="1.4" stroke-linecap="round"/>

    <!-- Episode 3 -->
    <rect x="14" y="186" width="336" height="58" rx="10" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
    <text x="28" y="211" font-family="${FONT_STACK}" font-size="13.5" font-weight="500" fill="#333330">1222-Year-End Travel Outlook</text>
    <text x="28" y="231" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">已绑定音频 · 已读完</text>
    <path d="M320 214 a7 7 0 0 1 14 0 v5 a2 2 0 0 1 -2 2 h-1 v-6 h3 M320 214 v5 a2 2 0 0 0 2 2 h1 v-6 h-3" fill="none" stroke="#767570" stroke-width="1.3" stroke-linecap="round"/>
  </g>

  <!-- Guardian Opinion RSS folder -->
  <g transform="translate(20,412)">
    <rect x="0" y="0" width="350" height="44" rx="10" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
    <path d="M19 16 L25 22 L19 28" fill="none" stroke="#767570" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="36" y="27" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#333330">Guardian Opinion</text>
    <rect x="164" y="13" width="38" height="19" rx="5" fill="#ECEBE6" stroke="#CCCAC2" stroke-width="0.9"/>
    <text x="183" y="26" text-anchor="middle" font-family="${FONT_STACK}" font-size="10.5" fill="#767570">RSS</text>
    <text x="328" y="27" text-anchor="end" font-family="${FONT_STACK}" font-size="12" fill="#767570">12</text>
  </g>

  <!-- Reading folder -->
  <g transform="translate(20,468)">
    <rect x="0" y="0" width="350" height="44" rx="10" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
    <path d="M19 16 L25 22 L19 28" fill="none" stroke="#767570" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="36" y="27" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#333330">个人书架 · 英文原版</text>
    <text x="328" y="27" text-anchor="end" font-family="${FONT_STACK}" font-size="12" fill="#767570">4</text>
  </g>

  <!-- Callout hint -->
  <rect x="20" y="530" width="350" height="58" rx="10" fill="#EAE9E3" stroke="#DDDCD5" stroke-width="1"/>
  <text x="36" y="553" font-family="${FONT_STACK}" font-size="11.5" font-weight="600" fill="#333330">小提示：在「设置 → 抓取」更新订阅</text>
  <text x="36" y="573" font-family="${FONT_STACK}" font-size="11" fill="#767570">底部工具栏支持长按拖动调整图标顺序</text>

  <!-- Bottom toolbar -->
  <rect x="0" y="610" width="390" height="70" rx="0" fill="#ECEBE6"/>
  <line x1="0" y1="610" x2="390" y2="610" stroke="#DDDCD5" stroke-width="1"/>
  <g font-family="${FONT_STACK}" font-size="10.5" fill="#767570" text-anchor="middle">
    <text x="34" y="655">导入</text>
    <text x="88" y="655">新建目录</text>
    <text x="142" y="655">剪切</text>
    <text x="196" y="655">删除</text>
    <text x="250" y="655">加密</text>
    <text x="304" y="655">附加音频</text>
    <text x="358" y="655" fill="#333330" font-weight="600">设置</text>
  </g>
  <!-- Toolbar minimalist icons -->
  <g stroke="#767570" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <!-- Import -->
    <path d="M28 625 h12 v14 h-12 z M28 632 h8 M33 629 l3 3 -3 3"/>
    <!-- New folder -->
    <path d="M79 627 h6 l2 3 h10 v9 h-18 z M88 632 v5 M85.5 634.5 h5"/>
    <!-- Cut -->
    <circle cx="137" cy="637" r="2.5"/><circle cx="147" cy="637" r="2.5"/>
    <path d="M139 635 l8 -10 M145 635 l-8 -10"/>
    <!-- Trash -->
    <path d="M189 627 h14 M192 627 v-2 h8 v2 M191 627 l1 12 h8 l1 -12"/>
    <!-- Lock -->
    <rect x="244" y="631" width="12" height="8" rx="1.5"/>
    <path d="M247 631 v-3 a3 3 0 0 1 6 0 v3"/>
    <!-- Paperclip -->
    <path d="M308 628 v8 a4 4 0 0 1 -8 0 v-9 a2.5 2.5 0 0 1 5 0 v8 a1 1 0 0 1 -2 0 v-7"/>
  </g>
  <!-- Settings gear highlighted -->
  <circle cx="358" cy="632" r="6" fill="none" stroke="#333330" stroke-width="1.8"/>
  <circle cx="358" cy="632" r="2.2" fill="#333330"/>
  <!-- Callout circle around Settings -->
  <circle cx="358" cy="638" r="24" fill="none" stroke="#333330" stroke-width="1.4" stroke-dasharray="4 3"/>
</svg>`;

const svgPodcastSubscribe = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 660" width="390" height="660">
  <rect x="0" y="0" width="390" height="660" rx="28" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="2"/>
  <!-- Header -->
  <text x="24" y="46" font-family="${FONT_STACK}" font-size="18" font-weight="600" fill="#333330">设置</text>
  <text x="364" y="46" text-anchor="end" font-family="${FONT_STACK}" font-size="20" fill="#767570">×</text>

  <!-- 5-tab bar -->
  <rect x="18" y="64" width="354" height="40" rx="12" fill="#EAE9E3" stroke="#DDDCD5" stroke-width="1"/>
  <rect x="22" y="68" width="68" height="32" rx="9" fill="#F7F6F2" stroke="#CCCAC2" stroke-width="1"/>
  <g font-family="${FONT_STACK}" font-size="13" text-anchor="middle">
    <text x="56" y="89" fill="#333330" font-weight="600">抓取</text>
    <text x="126" y="89" fill="#767570">控制</text>
    <text x="195" y="89" fill="#767570">安全</text>
    <text x="264" y="89" fill="#767570">工具</text>
    <text x="334" y="89" fill="#767570">回收</text>
  </g>

  <!-- Sub switcher: 播客 / 英文RSS / 中文RSS -->
  <rect x="18" y="120" width="354" height="34" rx="10" fill="#EAE9E3" stroke="#DDDCD5" stroke-width="1"/>
  <rect x="22" y="124" width="112" height="26" rx="7" fill="#F7F6F2" stroke="#CCCAC2" stroke-width="1"/>
  <g font-family="${FONT_STACK}" font-size="12" text-anchor="middle">
    <text x="78" y="141" fill="#333330" font-weight="600">播客</text>
    <text x="195" y="141" fill="#767570">英文文章</text>
    <text x="312" y="141" fill="#767570">中文文章</text>
  </g>

  <!-- Settings card -->
  <rect x="18" y="168" width="354" height="148" rx="14" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
  <g font-family="${FONT_STACK}" font-size="12.5" fill="#333330">
    <text x="34" y="198">抓取范围</text>
    <text x="356" y="198" text-anchor="end" fill="#767570">最近 7 天</text>
    <line x1="34" y1="212" x2="356" y2="212" stroke="#ECEBE6" stroke-width="1"/>
    <text x="34" y="236">最多保留期数</text>
    <text x="356" y="236" text-anchor="end" fill="#767570">每档 10 期</text>
    <line x1="34" y1="250" x2="356" y2="250" stroke="#ECEBE6" stroke-width="1"/>
    <text x="34" y="274">仅在 Wi-Fi 下自动下载音频</text>
    <rect x="314" y="259" width="42" height="22" rx="11" fill="#6B6A64"/>
    <circle cx="345" cy="270" r="8" fill="#F7F6F2"/>
    <line x1="34" y1="288" x2="356" y2="288" stroke="#ECEBE6" stroke-width="1"/>
    <text x="34" y="306" font-size="11.5" fill="#767570">自动清除已读完文档 · 可按需开启</text>
  </g>

  <!-- Podcast list -->
  <text x="24" y="344" font-family="${FONT_STACK}" font-size="12" fill="#767570">精选播客（点击订阅，长按拖动排序）</text>

  <!-- Up First (checked & highlighted) -->
  <g transform="translate(18,358)">
    <rect x="0" y="0" width="354" height="62" rx="12" fill="#E2E0D9" stroke="#333330" stroke-width="1.4"/>
    <text x="18" y="27" font-family="${FONT_STACK}" font-size="14.5" font-weight="600" fill="#333330">Up First</text>
    <text x="18" y="47" font-family="${FONT_STACK}" font-size="11.5" fill="#555550">NPR 每日晨间新闻 · 约 15 分钟</text>
    <rect x="312" y="20" width="24" height="24" rx="7" fill="#333330"/>
    <path d="M318 32 l4 4 8 -9" fill="none" stroke="#F7F6F2" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </g>

  <!-- Short Wave -->
  <g transform="translate(18,430)">
    <rect x="0" y="0" width="354" height="58" rx="12" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
    <text x="18" y="25" font-family="${FONT_STACK}" font-size="14" font-weight="500" fill="#333330">Short Wave</text>
    <text x="18" y="44" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">NPR 每日科学趣闻 · 约 12 分钟</text>
    <rect x="312" y="17" width="24" height="24" rx="7" fill="none" stroke="#CCCAC2" stroke-width="1.4"/>
  </g>

  <!-- Planet Money -->
  <g transform="translate(18,498)">
    <rect x="0" y="0" width="354" height="58" rx="12" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
    <text x="18" y="25" font-family="${FONT_STACK}" font-size="14" font-weight="500" fill="#333330">Planet Money</text>
    <text x="18" y="44" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">NPR 经济与商业故事 · 约 25 分钟</text>
    <rect x="312" y="17" width="24" height="24" rx="7" fill="none" stroke="#CCCAC2" stroke-width="1.4"/>
  </g>

  <!-- Bottom Action Button -->
  <rect x="18" y="582" width="354" height="48" rx="12" fill="#333330"/>
  <text x="195" y="611" text-anchor="middle" font-family="${FONT_STACK}" font-size="14.5" font-weight="600" fill="#F7F6F2">立即更新</text>
  <!-- Step badge -->
  <circle cx="348" cy="364" r="12" fill="#333330"/>
  <text x="348" y="369" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" font-weight="700" fill="#F7F6F2">1</text>
  <circle cx="348" cy="586" r="12" fill="#767570"/>
  <text x="348" y="591" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" font-weight="700" fill="#F7F6F2">2</text>
</svg>`;

const svgUpFirstPlayer = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 660" width="390" height="660">
  <rect x="0" y="0" width="390" height="660" rx="28" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="2"/>
  <!-- Top subtle title -->
  <text x="26" y="42" font-family="${FONT_STACK}" font-size="12" fill="#767570">1224-Morning News Brief</text>
  <text x="364" y="42" text-anchor="end" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">Up First</text>
  <line x1="24" y1="54" x2="366" y2="54" stroke="#E2E0D9" stroke-width="1"/>

  <!-- Transcript body text -->
  <g font-family="${FONT_STACK}" font-size="14" fill="#333330">
    <text x="26" y="88" font-size="11.5" fill="#767570">A MARTÍNEZ, HOST:</text>
    <text x="26" y="114">Good morning. It&#39;s Tuesday, and here is</text>
    <text x="26" y="138">the news you need to start your day.</text>

    <!-- Highlighted active top zone hint -->
    <rect x="20" y="160" width="350" height="86" rx="10" fill="#E4DFD4" fill-opacity="0.55" stroke="#CCCAC2" stroke-width="0.9" stroke-dasharray="4 3"/>
    <text x="28" y="184">First, lawmakers returned to Capitol</text>
    <text x="28" y="208">Hill overnight to vote on a temporary</text>
    <text x="28" y="232">funding measure before the deadline.</text>

    <text x="26" y="280" font-size="11.5" fill="#767570">MICHEL MARTIN, HOST:</text>
    <text x="26" y="306">Meanwhile, forecasters warn a sweeping</text>
    <text x="26" y="330">winter storm could disrupt holiday air</text>
    <text x="26" y="354">travel across the Midwest and East.</text>

    <text x="26" y="400">Let&#39;s bring in our correspondent at</text>
    <text x="26" y="424">the airport to hear how airlines are</text>
    <text x="26" y="448">preparing for delays and cancellations.</text>
  </g>

  <!-- Center tap gesture badge -->
  <g transform="translate(108,476)">
    <rect x="0" y="0" width="174" height="58" rx="12" fill="#F7F6F2" stroke="#B5B3AA" stroke-width="1.2"/>
    <circle cx="28" cy="29" r="14" fill="#E2E0D9"/>
    <polygon points="24,22 24,36 35,29" fill="#333330"/>
    <text x="52" y="26" font-family="${FONT_STACK}" font-size="12" font-weight="600" fill="#333330">轻点屏幕中央</text>
    <text x="52" y="44" font-family="${FONT_STACK}" font-size="11" fill="#767570">开始 / 暂停播放</text>
  </g>

  <!-- Bottom inline audio bar -->
  <rect x="0" y="592" width="390" height="68" fill="#ECEBE6"/>
  <line x1="0" y1="592" x2="390" y2="592" stroke="#DDDCD5" stroke-width="1"/>
  <!-- Back arrow -->
  <path d="M32 626 l-8 0 M28 620 l-6 6 6 6" fill="none" stroke="#767570" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  <!-- 5 text playback controls -->
  <g font-family="${FONT_STACK}" font-size="13" text-anchor="middle">
    <rect x="52" y="608" width="48" height="36" rx="8" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="0.8"/>
    <text x="76" y="631" fill="#333330" font-weight="500">-10s</text>

    <rect x="106" y="608" width="48" height="36" rx="8" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="0.8"/>
    <text x="130" y="631" fill="#333330">上句</text>

    <rect x="160" y="608" width="48" height="36" rx="8" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="0.8"/>
    <text x="184" y="631" fill="#333330">下句</text>

    <rect x="214" y="608" width="48" height="36" rx="8" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="0.8"/>
    <text x="238" y="631" fill="#333330" font-weight="500">+30s</text>

    <rect x="268" y="608" width="52" height="36" rx="8" fill="#333330"/>
    <text x="294" y="631" fill="#F7F6F2" font-weight="600">对齐</text>
  </g>
  <text x="364" y="631" text-anchor="end" font-family="${FONT_STACK}" font-size="12.5" font-weight="600" fill="#767570">32%</text>

  <!-- Callout arrow pointing to Align button -->
  <line x1="294" y1="560" x2="294" y2="602" stroke="#333330" stroke-width="1.3" stroke-dasharray="3 2"/>
  <text x="294" y="553" text-anchor="middle" font-family="${FONT_STACK}" font-size="11" font-weight="600" fill="#333330">走神了？把音频拉回本页开头</text>
</svg>`;

const svgAlignmentDiagram = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 460" width="680" height="460">
  <rect x="0" y="0" width="680" height="460" rx="18" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1.5"/>
  <text x="340" y="38" text-anchor="middle" font-family="${FONT_STACK}" font-size="16.5" font-weight="700" fill="#333330">飞读「对齐」的核心价值与实现逻辑</text>
  <text x="340" y="60" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" fill="#767570">边听边翻页自动记锚点；走神听过头时，点一下「对齐」把音频拉回本页开头</text>

  <!-- Priority banner -->
  <rect x="34" y="78" width="612" height="44" rx="10" fill="#ECEBE6" stroke="#CCCAC2" stroke-width="1"/>
  <text x="52" y="105" font-family="${FONT_STACK}" font-size="12" font-weight="600" fill="#333330">拉回时参考：</text>
  <rect x="138" y="88" width="122" height="24" rx="6" fill="#333330"/>
  <text x="199" y="104" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.5" font-weight="600" fill="#F7F6F2">字幕精准锚点</text>
  <text x="274" y="105" font-family="${FONT_STACK}" font-size="13" fill="#767570">&gt;</text>
  <rect x="290" y="88" width="160" height="24" rx="6" fill="#E4DFD4" stroke="#B5B3AA" stroke-width="1"/>
  <text x="370" y="104" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.5" font-weight="600" fill="#333330">翻页锚点 / 微调校准</text>
  <text x="464" y="105" font-family="${FONT_STACK}" font-size="13" fill="#767570">&gt;</text>
  <rect x="480" y="88" width="144" height="24" rx="6" fill="#F7F6F2" stroke="#CCCAC2" stroke-width="1"/>
  <text x="552" y="104" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.5" font-weight="600" fill="#333330">语音权重估算兜底</text>

  <!-- Step 1: Page turn anchors -->
  <g transform="translate(34,142)">
    <rect x="0" y="0" width="190" height="150" rx="12" fill="#F3F2EE" stroke="#333330" stroke-width="1.3"/>
    <circle cx="26" cy="26" r="12" fill="#333330"/>
    <text x="26" y="31" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" font-weight="700" fill="#F7F6F2">1</text>
    <text x="46" y="31" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#333330">随翻页自动记锚点</text>
    <g font-family="${FONT_STACK}" font-size="11.2" fill="#555550">
      <text x="16" y="60">平时跟着听，读完翻页就记住</text>
      <text x="16" y="82">• 记下“本页开头 ↔ 此刻秒数”</text>
      <text x="16" y="102">• 停留 &lt; 3 秒：忽略乱翻页</text>
      <text x="16" y="122">• 语速异常/顺序冲突：自动拦截</text>
    </g>
  </g>

  <!-- Arrow 1 -> 2 -->
  <path d="M229 217 L241 217" stroke="#767570" stroke-width="2" stroke-linecap="round"/>
  <path d="M237 212 L243 217 L237 222" fill="none" stroke="#767570" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>

  <!-- Step 2: Distracted? Tap Align! -->
  <g transform="translate(245,142)">
    <rect x="0" y="0" width="190" height="150" rx="12" fill="#E4DFD4" fill-opacity="0.6" stroke="#333330" stroke-width="1.3"/>
    <circle cx="26" cy="26" r="12" fill="#333330"/>
    <text x="26" y="31" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" font-weight="700" fill="#F7F6F2">2</text>
    <text x="46" y="31" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#333330">走神点一下「对齐」</text>
    <g font-family="${FONT_STACK}" font-size="11.2" fill="#555550">
      <text x="16" y="60">音频播到当前页后面去了？</text>
      <text x="16" y="82">• 锁定当前页开头完整句子</text>
      <text x="16" y="102">• 按锚点反推对应的音频秒数</text>
      <text x="16" y="122">• 一键把音频拉回本页开头播放</text>
    </g>
  </g>

  <!-- Arrow 2 -> 3 -->
  <path d="M440 217 L452 217" stroke="#767570" stroke-width="2" stroke-linecap="round"/>
  <path d="M448 212 L454 217 L448 222" fill="none" stroke="#767570" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>

  <!-- Step 3: Silence snap + fallback + refinement -->
  <g transform="translate(456,142)">
    <rect x="0" y="0" width="190" height="150" rx="12" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="1"/>
    <circle cx="26" cy="26" r="12" fill="#333330"/>
    <text x="26" y="31" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" font-weight="700" fill="#F7F6F2">3</text>
    <text x="46" y="31" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#333330">越听越准的细节</text>
    <g font-family="${FONT_STACK}" font-size="11.2" fill="#555550">
      <text x="16" y="60">切入自然、微调还能更精准</text>
      <text x="16" y="82">• Android 吸附 ±2.5s 静音停顿</text>
      <text x="16" y="102">• 刚对齐后按上/下句微调会记住</text>
      <text x="16" y="122">• 无锚点时靠语音权重曲线兜底</text>
    </g>
  </g>

  <!-- Timeline visual showing runaway audio snapped back to current page start -->
  <rect x="34" y="312" width="612" height="126" rx="12" fill="#ECEBE6" stroke="#DDDCD5" stroke-width="1"/>
  <text x="52" y="337" font-family="${FONT_STACK}" font-size="11.5" font-weight="600" fill="#333330">场景还原：你停在第 3 页走神了，音频已经跑到 06:40 —— 点一下「对齐」直接拉回 04:15</text>

  <!-- Base timeline -->
  <line x1="72" y1="392" x2="608" y2="392" stroke="#B5B3AA" stroke-width="2.5" stroke-linecap="round"/>
  <!-- Active audio overshoot segment -->
  <line x1="330" y1="392" x2="520" y2="392" stroke="#8C6E5D" stroke-width="3.5" stroke-linecap="round"/>

  <!-- Snap-back curved arrow from 06:40 back to 04:15 -->
  <path d="M520 382 Q425 338 334 381" fill="none" stroke="#333330" stroke-width="2.2" stroke-dasharray="5 3"/>
  <polygon points="330,384 338,375 341,383" fill="#333330"/>
  <rect x="376" y="346" width="98" height="22" rx="6" fill="#333330"/>
  <text x="425" y="361" text-anchor="middle" font-family="${FONT_STACK}" font-size="10.5" font-weight="600" fill="#F7F6F2">点「对齐」拉回</text>

  <!-- Anchor dots -->
  <circle cx="88" cy="392" r="5" fill="#767570"/>
  <circle cx="206" cy="392" r="6" fill="#333330"/>
  <circle cx="330" cy="392" r="7" fill="#333330" stroke="#F7F6F2" stroke-width="2"/>
  <circle cx="520" cy="392" r="6" fill="#8C6E5D" stroke="#F7F6F2" stroke-width="1.5"/>

  <g font-family="${FONT_STACK}" font-size="10.5" fill="#555550" text-anchor="middle">
    <text x="88" y="414">00:00 第1页</text>
    <text x="206" y="414">02:05 翻页锚点</text>
    <text x="206" y="428" font-size="9.5" fill="#767570">(第2页开头)</text>
    <text x="330" y="414" font-weight="700" fill="#333330">04:15 翻页锚点</text>
    <text x="330" y="428" font-size="9.5" fill="#333330">(你所在的第3页开头)</text>
    <text x="520" y="414" font-weight="600" fill="#7A5B49">06:40 走神播到这</text>
    <text x="520" y="428" font-size="9.5" fill="#7A5B49">(已超过本页)</text>
  </g>
</svg>`;

const svgLookupTranslate = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 650" width="390" height="650">
  <rect x="0" y="0" width="390" height="650" rx="28" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="2"/>
  <!-- Selected paragraph -->
  <g font-family="${FONT_STACK}" font-size="13.5" fill="#333330">
    <text x="26" y="64">The report offers a candid </text>
    <rect x="26" y="74" width="328" height="24" rx="4" fill="#E4DFD4"/>
    <text x="26" y="91">autopsy of how the coalition unraveled</text>
    <rect x="26" y="100" width="210" height="24" rx="4" fill="#E4DFD4"/>
    <text x="26" y="117">under mounting fiscal strain.</text>
  </g>

  <!-- Floating Selection Toolbar -->
  <g transform="translate(120,136)">
    <rect x="0" y="0" width="142" height="36" rx="10" fill="#E4DFD4" stroke="#DDD8CE" stroke-width="1"/>
    <text x="36" y="23" text-anchor="middle" font-family="${FONT_STACK}" font-size="13" font-weight="500" fill="#2C2A27">复制</text>
    <line x1="71" y1="10" x2="71" y2="26" stroke="#B5B3AA" stroke-width="0.9"/>
    <text x="106" y="23" text-anchor="middle" font-family="${FONT_STACK}" font-size="13" font-weight="600" fill="#2C2A27">翻译</text>
  </g>

  <!-- Bottom Translation Popup Card (FeiRead exact style) -->
  <g transform="translate(14,200)">
    <rect x="0" y="0" width="362" height="388" rx="16" fill="#F7F6F2" stroke="#C8C6BE" stroke-width="1.2"/>
    <!-- Header bar -->
    <rect x="1" y="1" width="360" height="42" rx="15" fill="#EFEEE9"/>
    <line x1="1" y1="43" x2="361" y2="43" stroke="#DDDCD5" stroke-width="1"/>
    <text x="18" y="27" font-family="${FONT_STACK}" font-size="13" font-weight="600" fill="#333330">AI 翻译 · Gemini</text>
    <text x="288" y="27" font-family="${FONT_STACK}" font-size="12" fill="#767570">设置</text>
    <text x="336" y="27" font-family="${FONT_STACK}" font-size="16" fill="#767570">×</text>

    <!-- Full source quote -->
    <rect x="16" y="56" width="330" height="54" rx="8" fill="#EAE9E3"/>
    <text x="26" y="77" font-family="${FONT_STACK}" font-size="11.5" fill="#555550">autopsy of how the coalition unraveled</text>
    <text x="26" y="96" font-family="${FONT_STACK}" font-size="11.5" fill="#555550">under mounting fiscal strain.</text>

    <!-- Translation body -->
    <g font-family="${FONT_STACK}" font-size="13" fill="#333330">
      <text x="18" y="136" font-weight="600">这份报告坦率地剖析了该联盟如何在日</text>
      <text x="18" y="158" font-weight="600">益加剧的财政压力下瓦解。</text>
    </g>
    <line x1="18" y1="176" x2="344" y2="176" stroke="#ECEBE6" stroke-width="1"/>

    <!-- Vocabulary notes -->
    <g font-family="${FONT_STACK}" font-size="12" fill="#333330">
      <text x="18" y="200">• </text>
      <text x="30" y="200" font-weight="600">autopsy</text>
      <text x="82" y="200">：原指“验尸”，此处引申为事后深度</text>
      <text x="30" y="220" fill="#555550">复盘；词源希腊语 auto（亲自）+ ops（看）。</text>

      <text x="18" y="250">• </text>
      <text x="30" y="250" font-weight="600">unravel</text>
      <text x="80" y="250">：（计划、联盟等）崩溃、瓦解；本义</text>
      <text x="30" y="270" fill="#555550">指把缠绕的线头拆散解开。</text>

      <text x="18" y="300">• </text>
      <text x="30" y="300" font-weight="600">fiscal strain</text>
      <text x="106" y="300">：财政压力、资金吃紧。</text>
    </g>

    <!-- Prompt toolbar note -->
    <rect x="16" y="328" width="330" height="40" rx="8" fill="#EFEEE9" stroke="#DDDCD5" stroke-width="0.9"/>
    <text x="28" y="352" font-family="${FONT_STACK}" font-size="11" fill="#767570">提示词设置支持：复制  |  清空  |  设为默认 / 恢复默认</text>
  </g>

  <!-- Subtle bottom bar indicator -->
  <rect x="0" y="606" width="390" height="44" fill="#ECEBE6"/>
  <line x1="0" y1="606" x2="390" y2="606" stroke="#DDDCD5" stroke-width="1"/>
  <text x="195" y="633" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">内容较长时自动展开到与查词弹窗同高，整行翻页不截半行</text>
</svg>`;

const svgImportBind = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 540" width="390" height="540">
  <rect x="0" y="0" width="390" height="540" rx="24" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="2"/>
  <text x="24" y="42" font-family="${FONT_STACK}" font-size="17" font-weight="600" fill="#333330">导入文档与附加音频</text>
  <text x="364" y="42" text-anchor="end" font-family="${FONT_STACK}" font-size="19" fill="#767570">×</text>

  <!-- Target folder -->
  <rect x="20" y="62" width="350" height="52" rx="12" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
  <text x="36" y="84" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">目标目录（新增文档默认置顶）</text>
  <text x="36" y="104" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#333330">个人书架 · 英文原版</text>

  <!-- File & paste import card -->
  <rect x="20" y="128" width="350" height="122" rx="12" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
  <text x="36" y="154" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#333330">1. 文件与文本导入</text>
  <text x="36" y="176" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">支持 TXT / MD / EPUB / MOBI、多选拖拽、粘贴文本</text>
  <rect x="36" y="192" width="152" height="38" rx="9" fill="#ECEBE6" stroke="#CCCAC2" stroke-width="1"/>
  <text x="112" y="216" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" fill="#333330">选择本地文件</text>
  <rect x="202" y="192" width="152" height="38" rx="9" fill="#ECEBE6" stroke="#CCCAC2" stroke-width="1"/>
  <text x="278" y="216" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" fill="#333330">导入粘贴文本</text>

  <!-- Whisper transcription card -->
  <rect x="20" y="264" width="350" height="114" rx="12" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1"/>
  <text x="36" y="290" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#333330">2. 导入音频转文本并自动绑定</text>
  <text x="36" y="312" font-family="${FONT_STACK}" font-size="11.5" fill="#767570">调用硅基流动 / Groq Whisper 生成逐字稿与时间戳</text>
  <rect x="36" y="328" width="318" height="36" rx="9" fill="#333330"/>
  <text x="195" y="351" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" font-weight="600" fill="#F7F6F2">选择本地音频并转写导入</text>

  <!-- Bind existing doc to audio / audiobook folder -->
  <rect x="20" y="392" width="350" height="122" rx="12" fill="#E4DFD4" fill-opacity="0.55" stroke="#B5B3AA" stroke-width="1"/>
  <text x="36" y="418" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#333330">3. 为已有文档附加音频（目录底部「回形针」）</text>
  <rect x="36" y="432" width="318" height="32" rx="8" fill="#F7F6F2" stroke="#CCCAC2" stroke-width="1"/>
  <text x="195" y="452" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" fill="#333330">选择本地文件夹（整本有声书自动排序）</text>
  <rect x="36" y="472" width="318" height="30" rx="8" fill="#F7F6F2" stroke="#CCCAC2" stroke-width="1"/>
  <text x="195" y="491" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" fill="#333330">从全部文件中选择单文件</text>
</svg>`;

const svgSettingsOverview = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 310" width="640" height="310">
  <rect x="0" y="0" width="640" height="310" rx="16" fill="#F7F6F2" stroke="#DDDCD5" stroke-width="1.5"/>
  <text x="320" y="36" text-anchor="middle" font-family="${FONT_STACK}" font-size="15.5" font-weight="700" fill="#333330">「设置」五大标签页功能速览</text>

  <!-- 5 cards side by side -->
  <g transform="translate(20,56)">
    <rect x="0" y="0" width="112" height="226" rx="12" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="1"/>
    <rect x="12" y="14" width="88" height="28" rx="7" fill="#333330"/>
    <text x="56" y="33" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" font-weight="600" fill="#F7F6F2">抓取</text>
    <g font-family="${FONT_STACK}" font-size="11" fill="#555550" text-anchor="middle">
      <text x="56" y="70">播客订阅</text>
      <text x="56" y="92">(Up First 等)</text>
      <text x="56" y="122">英文 RSS</text>
      <text x="56" y="144">中文 RSS</text>
      <text x="56" y="174">抓取范围/篇数</text>
      <text x="56" y="196">繁简自动转换</text>
    </g>
  </g>

  <g transform="translate(142,56)">
    <rect x="0" y="0" width="112" height="226" rx="12" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="1"/>
    <rect x="12" y="14" width="88" height="28" rx="7" fill="#E4DFD4" stroke="#B5B3AA" stroke-width="1"/>
    <text x="56" y="33" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" font-weight="600" fill="#333330">控制</text>
    <g font-family="${FONT_STACK}" font-size="11" fill="#555550" text-anchor="middle">
      <text x="56" y="70">浅色 / 深色</text>
      <text x="56" y="92">/ 墨水屏</text>
      <text x="56" y="122">防自动息屏</text>
      <text x="56" y="144">口哨声控翻页</text>
      <text x="56" y="174">字号与断字</text>
      <text x="56" y="196">本地文档目录</text>
    </g>
  </g>

  <g transform="translate(264,56)">
    <rect x="0" y="0" width="112" height="226" rx="12" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="1"/>
    <rect x="12" y="14" width="88" height="28" rx="7" fill="#E4DFD4" stroke="#B5B3AA" stroke-width="1"/>
    <text x="56" y="33" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" font-weight="600" fill="#333330">安全</text>
    <g font-family="${FONT_STACK}" font-size="11" fill="#555550" text-anchor="middle">
      <text x="56" y="70">坚果云同步</text>
      <text x="56" y="92">(WebDAV)</text>
      <text x="56" y="122">Wi-Fi 自动同步</text>
      <text x="56" y="144">端到端加密</text>
      <text x="56" y="174">本地快照备份</text>
      <text x="56" y="196">导出 / 恢复</text>
    </g>
  </g>

  <g transform="translate(386,56)">
    <rect x="0" y="0" width="112" height="226" rx="12" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="1"/>
    <rect x="12" y="14" width="88" height="28" rx="7" fill="#E4DFD4" stroke="#B5B3AA" stroke-width="1"/>
    <text x="56" y="33" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" font-weight="600" fill="#333330">工具</text>
    <g font-family="${FONT_STACK}" font-size="11" fill="#555550" text-anchor="middle">
      <text x="56" y="70">局域网</text>
      <text x="56" y="92">网络磁盘</text>
      <text x="56" y="126">电脑直连传书</text>
      <text x="56" y="160">MDict 离线</text>
      <text x="56" y="182">词库导入管理</text>
    </g>
  </g>

  <g transform="translate(508,56)">
    <rect x="0" y="0" width="112" height="226" rx="12" fill="#F3F2EE" stroke="#CCCAC2" stroke-width="1"/>
    <rect x="12" y="14" width="88" height="28" rx="7" fill="#E4DFD4" stroke="#B5B3AA" stroke-width="1"/>
    <text x="56" y="33" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" font-weight="600" fill="#333330">回收</text>
    <g font-family="${FONT_STACK}" font-size="11" fill="#555550" text-anchor="middle">
      <text x="56" y="76">单独恢复文档</text>
      <text x="56" y="108">整目录恢复</text>
      <text x="56" y="140">保留 30 天</text>
      <text x="56" y="172">一键清空</text>
      <text x="56" y="194">自动清理音频</text>
    </g>
  </g>
</svg>`;

// ---------------------------------------------------------------------------
// EPUB CSS
// ---------------------------------------------------------------------------

const manualCss = `@charset "UTF-8";
body {
  font-family: "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  color: #333330;
  line-height: 1.75;
  font-size: 1em;
  margin: 0;
  padding: 0 4%;
  background: transparent;
}
h1 {
  font-size: 1.65em;
  line-height: 1.3;
  margin: 0.9em 0 0.5em;
  padding-bottom: 0.35em;
  border-bottom: 1.5px solid #CCCAC2;
  color: #222220;
  font-weight: 700;
}
h2 {
  font-size: 1.22em;
  line-height: 1.38;
  margin: 1.35em 0 0.45em;
  color: #2C2A27;
  font-weight: 700;
}
h3 {
  font-size: 1.05em;
  margin: 1em 0 0.35em;
  color: #333330;
  font-weight: 600;
}
p {
  margin: 0.6em 0;
  text-align: left;
}
ul, ol {
  margin: 0.5em 0 0.7em;
  padding-left: 1.45em;
}
li {
  margin: 0.35em 0;
}
.eyebrow {
  font-size: 0.82em;
  letter-spacing: 0.08em;
  color: #767570;
  margin: 1.1em 0 0.2em;
  text-transform: uppercase;
}
.lead {
  font-size: 1.02em;
  color: #4A4944;
  margin-bottom: 0.9em;
}
.cover-wrap {
  text-align: center;
  padding: 1.2em 0 0.8em;
}
.cover-img {
  max-width: 82%;
  height: auto;
  border-radius: 12px;
  border: 1px solid #DDDCD5;
  display: block;
  margin: 0 auto 1.2em;
}
.cover-title {
  font-size: 2em;
  font-weight: 700;
  color: #222220;
  margin: 0.2em 0 0.15em;
  border: none;
  padding: 0;
}
.cover-subtitle {
  font-size: 1.05em;
  color: #767570;
  margin: 0.2em 0 1em;
}
.cover-meta {
  font-size: 0.88em;
  color: #767570;
  border-top: 1px solid #DDDCD5;
  display: inline-block;
  padding-top: 0.65em;
  margin-top: 0.6em;
}
.figure-box {
  margin: 1.1em auto;
  text-align: center;
  page-break-inside: avoid;
  break-inside: avoid;
}
.figure-box img {
  max-width: 100%;
  height: auto;
  border-radius: 10px;
  border: 1px solid #DDDCD5;
  display: block;
  margin: 0 auto;
}
.figure-box img.phone-shot {
  max-width: 78%;
}
.figure-caption {
  font-size: 0.84em;
  color: #767570;
  margin-top: 0.45em;
  line-height: 1.45;
  text-align: center;
}
.callout {
  background: #F3F2EE;
  border-left: 3.5px solid #333330;
  border-radius: 0 8px 8px 0;
  padding: 0.7em 0.95em;
  margin: 0.95em 0;
  font-size: 0.95em;
  page-break-inside: avoid;
  break-inside: avoid;
}
.callout-soft {
  background: #F7F6F2;
  border: 1px solid #DDDCD5;
  border-radius: 8px;
  padding: 0.7em 0.95em;
  margin: 0.95em 0;
  font-size: 0.95em;
  page-break-inside: avoid;
  break-inside: avoid;
}
.callout-title {
  font-weight: 700;
  color: #222220;
  margin-bottom: 0.25em;
}
.badge {
  display: inline-block;
  background: #333330;
  color: #F7F6F2;
  font-size: 0.78em;
  font-weight: 700;
  padding: 0.08em 0.5em;
  border-radius: 5px;
  margin-right: 0.35em;
  vertical-align: baseline;
}
.key {
  display: inline-block;
  background: #ECEBE6;
  border: 1px solid #CCCAC2;
  border-radius: 5px;
  padding: 0.02em 0.42em;
  font-size: 0.9em;
  font-weight: 600;
  color: #222220;
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 0.9em 0;
  font-size: 0.92em;
  page-break-inside: avoid;
  break-inside: avoid;
}
th, td {
  border: 1px solid #DDDCD5;
  padding: 0.5em 0.6em;
  text-align: left;
  vertical-align: top;
}
th {
  background: #ECEBE6;
  font-weight: 600;
  color: #222220;
}
.toc-list {
  list-style: none;
  padding-left: 0;
}
.toc-list li {
  margin: 0.5em 0;
  padding: 0.3em 0;
  border-bottom: 1px dashed #DDDCD5;
}
.toc-list a {
  text-decoration: none;
  color: #333330;
  font-weight: 500;
}
`;

// ---------------------------------------------------------------------------
// XHTML Helpers & Chapter Content
// ---------------------------------------------------------------------------

const wrapXhtml = (title, bodyHtml) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${esc(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles/manual.css" />
</head>
<body>
${bodyHtml}
</body>
</html>`;

const chapters = [
  {
    id: 'cover',
    href: 'cover.xhtml',
    title: '封面',
    inToc: false,
    content: wrapXhtml(
      '飞读 FeiRead 使用说明书',
      `<div class="cover-wrap">
  <img class="cover-img" src="images/cover.jpg" alt="飞读使用说明书封面插画" />
  <h1 class="cover-title">飞读 FeiRead 使用说明书</h1>
  <p class="cover-subtitle">从播客「边听边读」到全能极简阅读，图文入门手册</p>
  <p class="cover-meta">版本：2026 实用图文版 · 适用手机、平板与墨水屏</p>
</div>`
    ),
  },
  {
    id: 'ch01',
    href: 'ch01-quick-start.xhtml',
    title: '序言：三分钟认识飞读',
    inToc: true,
    content: wrapXhtml(
      '序言：三分钟认识飞读',
      `<p class="eyebrow">QUICK START</p>
<h1>序言：三分钟认识飞读</h1>
<p class="lead">飞读（FeiRead）是一款面向深度阅读与英语听读的极简阅读器。没有信息流干扰，打开就是干净的目录和文字，尤其擅长<strong>「边听播客/有声书、边看文稿、顺手查词翻译」</strong>。</p>

<div class="callout">
  <div class="callout-title">这本书怎么读最快？</div>
  <p>我们先用大家最常用的 NPR 新闻播客 <strong>Up First</strong> 做完整演示，带你走通「订阅 → 边听边读 → 走神一键对齐」的全过程，并把<strong>对齐的核心价值与原理</strong>讲透；后面再逐一介绍护眼排版、离线查词、AI 翻译、文档导入、有声书与多端同步。</p>
</div>

<h2>主界面只需要记住两层</h2>
<ul>
  <li><strong>目录界面</strong>：管理文件夹与文章。订阅内容可在「设置 → 抓取」点击 <span class="key">立即更新</span>（开启「换一批」的栏目目录旁也支持一键换批）；底部工具栏提供 <span class="key">导入</span> <span class="key">新建目录</span> <span class="key">剪切</span> <span class="key">删除</span> <span class="key">加密</span> <span class="key">附加音频</span> <span class="key">设置</span>（长按图标还能拖动调整顺序）。</li>
  <li><strong>阅读界面</strong>：全屏专注看正文。未绑定音频时静静阅读；绑定了音频（如 Up First）后，轻点屏幕中央就能播/停，底部会自动切换为精简播放控制条。</li>
</ul>

<div class="figure-box">
  <img class="phone-shot" src="images/ui_tree_upfirst.svg" alt="飞读目录界面示意图" />
  <div class="figure-caption">图 1-1：飞读目录界面。展开「Up First」即可看到带耳机图标的播客期数，右下角齿轮进入「设置」。</div>
</div>

<h2>文档排序小规则（省心不乱跑）</h2>
<ul>
  <li><strong>自己新增的文档</strong>：无论新建、导入、移入目录还是从回收站恢复，都会<strong>默认放在目标目录最前面</strong>；批量导入或多选移动时会保留它们原有的先后顺序。</li>
  <li><strong>自动抓取的订阅内容</strong>：播客、RSS 文章以及带日期的 <em>The Daily</em> 投递文档，会严格按照<strong>发布时间倒序</strong>排列。哪怕某一期晚了几天才补抓成功，也不会抢到最新一期前面。</li>
</ul>`
    ),
  },
  {
    id: 'ch02',
    href: 'ch02-upfirst.xhtml',
    title: '第一章：以 Up First 为例，开启「边听边读」',
    inToc: true,
    content: wrapXhtml(
      '第一章：以 Up First 为例，开启「边听边读」',
      `<p class="eyebrow">CHAPTER 01 · HANDS-ON</p>
<h1>第一章：以 Up First 为例，开启「边听边读」</h1>
<p class="lead"><strong>Up First</strong> 是美国国家公共电台（NPR）的每日晨间新闻播客，每期约 15 分钟、发音清晰、官方提供完整逐字稿，非常适合作为你体验飞读「边听边读」的第一站。</p>

<div class="figure-box">
  <img src="images/scene_upfirst.jpg" alt="边听 Up First 边阅读插画" />
  <div class="figure-caption">图 2-1：清晨戴上耳机听一期 Up First，眼睛跟着文字走，遇到生词随时点开查词或翻译。</div>
</div>

<h2>第一步：订阅 Up First</h2>
<ol>
  <li>在目录界面点击底部右下角的 <span class="key">设置</span> 图标。</li>
  <li>进入顶部的 <span class="key">抓取</span> 标签页，再切换到 <span class="key">播客</span> 子栏目。</li>
  <li>先确认几个实用选项：
    <ul>
      <li><strong>抓取范围</strong>：比如选「最近 7 天」（填不限时则不按天数截断）。</li>
      <li><strong>最多保留期数</strong>：防止旧期数越积越多占空间。</li>
      <li><strong>仅在 Wi-Fi 下自动下载音频</strong>：建议开启，出门不费流量。</li>
    </ul>
  </li>
  <li>在播客列表中点击勾选 <strong>Up First</strong>（同列表还精选了 <em>Short Wave</em>、<em>Planet Money</em>、<em>The Audio Long Read</em> 等 12 档英文播客）。</li>
  <li>点击底部的 <span class="key">立即更新</span>，飞读会自动拉取最新期数的<strong>官方逐字稿和对应音频</strong>，并自动建好 <strong>Up First</strong> 目录。</li>
</ol>

<div class="figure-box">
  <img class="phone-shot" src="images/ui_podcast_upfirst.svg" alt="设置中的播客订阅界面示意图" />
  <div class="figure-caption">图 2-2：在「设置 → 抓取 → 播客」中勾选 Up First，再点底部「立即更新」即可自动抓取文稿与音频。</div>
</div>

<div class="callout-soft">
  <div class="callout-title">小贴士：如果刚发布那一刻没抓到文稿怎么办？</div>
  <p>有的播客音频先上线、官方逐字稿晚几小时才补齐。飞读不会把它误判成“已跳过”，而是自动记为<strong>待重试</strong>，后续在抓取时间范围内更新时会自动帮你补抓进来。</p>
</div>

<h2>第二步：打开文章，轻点中央开始听读</h2>
<ol>
  <li>回到目录界面，展开 <strong>Up First</strong> 文件夹。标题旁带有<strong>耳机小图标</strong>的条目，说明音频已经绑定就绪。</li>
  <li>点开最新一期文章（例如 <code>1224-Morning News Brief</code>）。</li>
  <li><strong>轻点屏幕中央</strong>，音频立刻开始播放（再点一次就暂停）。</li>
  <li>播放开始后，底部工具栏会自动切换成 <strong>5 个纯文字控制键</strong>，安静克制、不怕误触。</li>
</ol>

<div class="figure-box">
  <img class="phone-shot" src="images/ui_upfirst_player.svg" alt="Up First 边听边读播放界面示意图" />
  <div class="figure-caption">图 2-3：播放时轻点中央暂停/继续，底部出现「-10s / 上句 / 下句 / +30s / 对齐」五个实用按键。</div>
</div>

<h2>第三步：熟悉底部五个播放控制键</h2>
<table>
  <tr>
    <th style="width: 22%;">按键</th>
    <th>作用与使用场景</th>
  </tr>
  <tr>
    <td><span class="key">-10s</span></td>
    <td>向后倒退 10 秒，顺带轻吸到附近句首，没听清刚才那句话时很好用。</td>
  </tr>
  <tr>
    <td><span class="key">上句</span></td>
    <td>离线识别句子边界，一键回到上一句开头，精听跟读神器。</td>
  </tr>
  <tr>
    <td><span class="key">下句</span></td>
    <td>跳过当前句，直接听下一句开头。</td>
  </tr>
  <tr>
    <td><span class="key">+30s</span></td>
    <td>向前快进 30 秒，用来略过播客片头广告或赞助口播。</td>
  </tr>
  <tr>
    <td><span class="key">对齐</span></td>
    <td><strong>核心按键！</strong>当你听着听着走神了、发现音频已经播到当前页面后面去了，不用费劲拖进度条，只需点一下 <span class="key">对齐</span>，飞读就会根据翻页记住的锚点，<strong>立刻把音频拉回到与当前页面开头对齐的进度</strong>并继续播放。</td>
  </tr>
</table>

<p>另外，只要音频处于播放状态，口哨声控翻页就会自动暂时关闭，避免播客声音误触发翻页；暂停或退出后恢复如常。</p>`
    ),
  },
  {
    id: 'ch03',
    href: 'ch03-alignment.xhtml',
    title: '第二章：走神了点一下就拉回——「对齐」的核心价值与原理',
    inToc: true,
    content: wrapXhtml(
      '第二章：走神了点一下就拉回——「对齐」的核心价值与原理',
      `<p class="eyebrow">CHAPTER 02 · PRINCIPLE</p>
<h1>第二章：走神了点一下就拉回——「对齐」的核心价值与原理</h1>
<p class="lead">边听播客边看文稿时，最常见的小烦恼不是“一开始不会用”，而是<strong>听着听着走神了几十秒，回过神来眼睛还停在当前页，耳朵里的音频却已经跑到后面去了</strong>。飞读的「对齐」功能，就是专门解决这个痛点的。</p>

<div class="callout">
  <div class="callout-title">一句话记住「对齐」的核心价值</div>
  <p>平时跟着听、随着播放进度翻页时，飞读会默默记住一个个<strong>翻页锚点</strong>；等你一走神、发现音频已经超过了当前页面内容，只要点一下 <span class="key">对齐</span>，就能<strong>一键把音频拉回到与当前页面开头内容对齐的进度</strong>，完全不用自己倒退、拖进度条盲找。</p>
</div>

<div class="figure-box">
  <img src="images/ui_alignment_diagram.svg" alt="飞读对齐核心价值与实现逻辑图解" />
  <div class="figure-caption">图 3-1：平时随翻页记锚点，走神听过头时点一下「对齐」，飞读就会把音频拉回本页开头并尽量切在自然停顿处。</div>
</div>

<h2>第一步：平时边听边翻页，飞读在后台记住一个个锚点</h2>
<p>你不需要专门去做任何“打点”操作。只要音频正在播放、你顺着听的节奏读完一页并翻到下一页时，飞读就会悄悄在后台记下一枚<strong>翻页边界锚点</strong>：把<strong>「新一页开头的文字位置 ↔ 翻页那一刻的音频秒数」</strong>存成一对对应关系。</p>
<p>听完几页后，整篇文章里就自然立起了一排贴合你实际听感与真实语速的“路牌”。</p>
<p>为了防止你只是随手乱翻找某段话就把进度记歪，它内置了<strong>三重防污染护栏</strong>：</p>
<ul>
  <li><strong>停留时长门槛</strong>：如果上一页停留不到 <strong>3 秒</strong>（明显是在快速略过或乱翻），直接忽略不记录；</li>
  <li><strong>单页语速检验</strong>：算出你在这一页对应的“朗读速度”，如果快到或慢到违背人类正常说话速度（已按当前倍速自动换算），直接拦截；</li>
  <li><strong>全局单调性检验</strong>：新锚点必须位于前后已有锚点之间的合理速度区间里，保证整篇文章的锚点从头到尾严格递增、绝不打架。</li>
</ul>

<h2>第二步：走神听过头时，点一下「对齐」究竟发生了什么？</h2>
<p>当你发现自己还停在第 3 页、音频却已经播到后面某段时，点一下底部播放栏最右侧的 <span class="key">对齐</span>，飞读会瞬间在本地完成 4 件事：</p>
<ol>
  <li><strong>锁定本页开头</strong>：自动识别当前页面最干净的完整首句位置（不会停在半句话或非朗读标签上）；</li>
  <li><strong>按优先级算出目标秒数</strong>：优先查<strong>字幕/Whisper 精准锚点</strong>，其次用你<strong>翻页与微调记下的锚点</strong>（两点之间按语音权重分段插值），如果还没积累任何锚点则用<strong>语音权重曲线估算</strong>兜底；</li>
  <li><strong>吸附自然停顿（Android）</strong>：在手机本地音频上，还会探测目标秒数前后 ±2.5 秒内最近的语音停顿（静音边界），尽量从换气口开始播放，避免把一个单词从中间劈开；</li>
  <li><strong>把音频拉回并继续播放</strong>：直接将播放进度跳回该秒数，屏幕轻提示 <code>已对齐到本页</code>。</li>
</ol>

<div class="callout-soft">
  <div class="callout-title">贴心细节：拉回后微调，飞读还会越用越准</div>
  <p>如果点完 <span class="key">对齐</span> 后你觉得还差一两句，紧接着用 <span class="key">-10s</span> / <span class="key">上句</span> / <span class="key">下句</span> / <span class="key">+30s</span> 微调到刚刚好的地方，飞读会把你微调后的位置记作一枚更准确的新锚点。下次再拉回这附近时，就会一步到位。</p>
</div>

<h2>第三步：为什么刚打开还没翻页时，也能估得八九不离十？</h2>
<p>如果你才刚开始听第一页、或者还没积累几个翻页锚点就走神了，飞读依然有一份离线算好的<strong>「语音权重曲线」</strong>作为兜底，而不是傻傻地按“字符数比例”硬猜：</p>
<ul>
  <li><strong>剔除不念的内容</strong>：自动跳过 Markdown 链接、图片语法、代码块、YAML 开头元数据以及播客说话人前缀（如全大写的 <code>MICHAEL BARBARO:</code>）；</li>
  <li><strong>按真实语速加权</strong>：中文按汉字、英文按音节，并给数字（如 <code>2026</code>）、缩写（如 <code>U.S.</code>）和句末停顿分配更贴近真人朗读的权重。</li>
</ul>
<p>另外，如果文档是通过 <strong>Whisper 音频转写</strong>导入的，或者自带时间戳字幕，整篇文章本身就自带密集的<strong>字幕精准锚点</strong>，优先级最高——走神后点一下 <span class="key">对齐</span>，几乎可以分毫不差地拉回本页开头。</p>

<h2>两个让「对齐」更顺手的小贴士</h2>
<ul>
  <li><strong>遇到片头广告或语速突变</strong>：用 <span class="key">+30s</span> / <span class="key">上句</span> / <span class="key">下句</span> 找到正题开头后，停在对应页正常往后听、翻几页，飞读就会记住这段真实的节奏。</li>
  <li><strong>觉得历史锚点被记偏了</strong>：回到目录页选中该文档，点底部回形针（管理附加音频），点击 <span class="key">重置校准</span> 即可清空旧锚点，重新积累。</li>
</ul>`
    ),
  },
  {
    id: 'ch04',
    href: 'ch04-reading.xhtml',
    title: '第三章：沉浸阅读、翻页与护眼排版',
    inToc: true,
    content: wrapXhtml(
      '第三章：沉浸阅读、翻页与护眼排版',
      `<p class="eyebrow">CHAPTER 03 · READING</p>
<h1>第三章：沉浸阅读、翻页与护眼排版</h1>
<p class="lead">飞读针对手机、平板以及墨水屏设备都做了专门的克制设计，尽量像读一本安静的纸质书。</p>

<div class="figure-box">
  <img src="images/scene_modes.jpg" alt="浅色、深色、墨水屏三种颜色模式示意" />
  <div class="figure-caption">图 4-1：在「设置 → 控制 → 颜色模式」中可随时切换浅色纸感、深色护眼与纯黑白墨水屏模式。</div>
</div>

<h2>三种颜色模式</h2>
<ul>
  <li><strong>浅色</strong>：柔和哑光米灰纸感底色 + 深炭墨色文字，适合白天 LCD/OLED 屏幕长时间阅读，对比柔和不刺眼。</li>
  <li><strong>深色</strong>：统一低眩光深灰背景与柔银文字，适合夜间暗光环境。</li>
  <li><strong>墨水屏</strong>：纯白底色 + 纯黑文字，零背景抖动、零过渡动画、零阴影，专为电子墨水屏优化残影和刷新速度。</li>
</ul>

<h2>排版与整页翻页体验</h2>
<ul>
  <li><strong>全局字号与自动断字</strong>：在「设置 → 控制 → 字体设置」中调整字号（对所有文档统一生效），并可开启<strong>自动断字</strong>，让行末较长的英文单词按音节自动用连字符换行，避免右侧留出难看的大空白。</li>
  <li><strong>干净的整页翻页</strong>：每次翻页都以完整一行对齐，<strong>翻到最后一页时也会整页翻过去</strong>，不会再把倒数第二页的半屏内容混在一起；滑到底部时也不会多出空白页。</li>
  <li><strong>自动记录进度与已读完成</strong>：阅读进度实时保存，退出阅读且到达末尾时准确标记为已读完，避免未读完就误判成 100%。</li>
  <li><strong>防自动息屏</strong>：可在「设置 → 控制」中设置阅读时保持亮屏的时长（3 / 5 / 10 / 15 分钟）。</li>
</ul>

<h2>解放双手的「口哨翻页」</h2>
<p>冬天把手缩在被窝里、或边吃早餐边看书时，可以在「设置 → 控制 → 声控翻页」里开启<strong>口哨按钮</strong>（并可调低/中/高灵敏度）。未播放音频时，阅读界面的底部工具栏会出现音符按钮——点亮后，<strong>轻轻吹一声口哨就能自动翻到下一页</strong>。</p>

<h2>书签、笔记与文档大纲</h2>
<ul>
  <li><strong>书签与阅读笔记</strong>：阅读时可随时为当前位置添加书签与笔记，页边会显示简洁标记，轻点即可查看或编辑；清空笔记内容会自动移除书签（并同步到其他设备）。</li>
  <li><strong>大纲跳转与一键返回</strong>：支持打开文档结构目录快速跳转章节；跳转后右下角进度旁会临时出现<strong>返回箭头</strong>，单击回到跳转前位置，长按清除返回标记。</li>
</ul>`
    ),
  },
  {
    id: 'ch05',
    href: 'ch05-lookup-translate.xhtml',
    title: '第四章：离线查词与 AI 翻译',
    inToc: true,
    content: wrapXhtml(
      '第四章：离线查词与 AI 翻译',
      `<p class="eyebrow">CHAPTER 04 · DICTIONARY &amp; AI</p>
<h1>第四章：离线查词与 AI 翻译</h1>
<p class="lead">读英文原版书或听播客遇到生词时，飞读同时准备了<strong>离线词典秒查</strong>和<strong>AI 深度翻译解析</strong>两套工具，互不干扰。</p>

<div class="figure-box">
  <img src="images/scene_translate.jpg" alt="查词与翻译示意图" />
  <div class="figure-caption">图 5-1：单个生词用离线词库秒查，整句习语、难词和词源拆解交给 AI 翻译。</div>
</div>

<h2>离线 MDict 词库（无网秒查）</h2>
<ol>
  <li>在「设置 → 工具」里导入你自己的 <code>.mdx</code> 词库文件（支持多本词库并拖动调整查词顺序）。</li>
  <li>阅读时轻点不认识的英文单词，底部即刻弹出释义卡片。</li>
  <li><strong>自适应高度与整行翻页</strong>：释义短时保持小巧不遮正文；内容多时自动向上展开以展示更多信息，并且翻页时始终<strong>整行显示</strong>，不截半行。</li>
</ol>

<h2>划词工具栏与 AI 翻译弹窗</h2>
<p>长按选中一段文字后，上方会出现与阅读主题配色一致的精简工具栏：<span class="key">复制</span> <span class="key">翻译</span>。点击 <span class="key">翻译</span> 后，底部会弹出风格与查词卡片完全统一的 AI 翻译弹窗：</p>

<div class="figure-box">
  <img class="phone-shot" src="images/ui_lookup_translate.svg" alt="划词工具栏与 AI 翻译弹窗示意图" />
  <div class="figure-caption">图 5-2：划词后点「翻译」，弹窗会完整引用原文、给出中文译文，并按提示词列出习语、难词与词源。</div>
</div>

<ul>
  <li><strong>完整引用原文</strong>：选中的句子无论多长，弹窗顶部都会完整引用，方便对照逐句核对。</li>
  <li><strong>自动展开 &amp; 整行翻页</strong>：译文和词源较多时，弹窗自动展开到与查词弹窗最大时一致的高度，滚动和翻页同样整行对齐。</li>
  <li><strong>内置 6 个服务预设</strong>：在翻译弹窗右上角点「设置」，可直接选择 <strong>硅基流动、Groq、智谱、DeepSeek、Gemini、自定义</strong> 六种接口；选好后填入对应 API Key 即可使用（若已在「导入」配过硅基流动或 Groq 的 Key，会自动复用）。</li>
  <li><strong>Gemini 贴心优化</strong>：预设内置了 Google OpenAI 兼容接口地址，并提供 <code>gemini-2.5-flash</code> 与 <code>gemini-2.5-flash-lite</code> 一键切换；输出上限已放宽以防止思考 Token 截断译文。</li>
</ul>

<div class="callout-soft">
  <div class="callout-title">提示词管理小按钮</div>
  <p>在翻译设置中，提示词文本框上方配有三个顺手按钮：<span class="key">复制</span>（一键复制全部提示词）、<span class="key">清空</span>（二次确认防误删），以及智能切换的 <span class="key">设为默认</span> / <span class="key">恢复默认</span>——框里有内容时显示「设为默认」，点开始/保存就会把当前内容存为你的个人默认；框为空时显示「恢复默认」，一点即可填回默认提示词。</p>
</div>`
    ),
  },
  {
    id: 'ch06',
    href: 'ch06-imports-audiobook.xhtml',
    title: '第五章：导入文档、有声书与 RSS 订阅',
    inToc: true,
    content: wrapXhtml(
      '第五章：导入文档、有声书与 RSS 订阅',
      `<p class="eyebrow">CHAPTER 05 · LIBRARY</p>
<h1>第五章：导入文档、有声书与 RSS 订阅</h1>
<p class="lead">除了听播客，飞读同样适合拿来读自己的电子书、本地长文章、有声书以及精选外刊 RSS。</p>

<div class="figure-box">
  <img src="images/scene_import.jpg" alt="文档、电子书与有声书文件夹汇聚插画" />
  <div class="figure-caption">图 6-1：TXT / MD / EPUB / MOBI 文档、本地音频和整本有声书都能统一放进目录里安静阅读。</div>
</div>

<div class="figure-box">
  <img class="phone-shot" src="images/ui_import_bind.svg" alt="导入文档与附加音频界面示意图" />
  <div class="figure-caption">图 6-2：在「导入」窗口可导入文件、粘贴文本或转写音频；在目录里点「回形针」可为已有文档绑定单音频或整本有声书文件夹。</div>
</div>

<h2>导入本地文档与电子书</h2>
<ul>
  <li>在目录底部点击 <span class="key">导入</span>，支持导入 <strong>TXT、MD、EPUB、MOBI</strong>，也支持直接粘贴文字或从其他应用分享打开。</li>
  <li>重复内容会自动识别并跳过，避免目录里堆满相同文件。</li>
  <li>若电子书内含插图，飞读会保存到本地目录并在阅读时清晰呈现，轻点图片还能放大预览。</li>
</ul>

<h2>绑定本地音频 &amp; 整本有声书文件夹</h2>
<p>如果你手头已经有一本书的电子版 + 几十个分章 MP3，完全不需要手动合并音频：</p>
<ol>
  <li>在目录中选中这篇文档（不要多选）。</li>
  <li>点击底部工具栏的<strong>回形针图标</strong>（附加音频）。</li>
  <li>选择 <span class="key">选择本地文件夹（整本有声书）</span>。飞读会自动按自然数字顺序（第 1 章、第 2 章……第 10 章）排好曲目，并把所有章节拼成一条<strong>无缝的虚拟总时间轴</strong>。</li>
  <li>之后就像听单期 Up First 一样边听边读即可；如果文件夹里新放进了音频，点击「刷新文件夹曲目」就会重新扫描。</li>
</ol>

<h2>没有文稿？直接用「音频转文本」</h2>
<p>在「导入」弹窗中选择 <span class="key">选择本地音频并转写导入</span>，可调用硅基流动或 Groq 的 Whisper 接口，支持自动/中文/英文识别，生成文稿后<strong>自动绑定好音频与时间戳</strong>，开箱就能边听边读。</p>

<h2>RSS 文章订阅（中英文外刊）</h2>
<p>在「设置 → 抓取」中切换到 <span class="key">英文文章</span> 或 <span class="key">中文文章</span>，内置了 <strong>联合早报、TIME Ideas、Guardian Opinion</strong> 等精选源，也支持添加自定义 RSS 源。你可以分别设置抓取范围、每次篇数、最多保留篇数、自动清除已读完文章，中文订阅还支持<strong>繁体自动转简体</strong>。</p>`
    ),
  },
  {
    id: 'ch07',
    href: 'ch07-sync-backup.xhtml',
    title: '第六章：多端同步、工具与数据安全',
    inToc: true,
    content: wrapXhtml(
      '第六章：多端同步、工具与数据安全',
      `<p class="eyebrow">CHAPTER 06 · SYNC &amp; SAFETY</p>
<h1>第六章：多端同步、工具与数据安全</h1>
<p class="lead">你的书架、阅读进度、笔记和听读校准锚点，都可以在手机、墨水屏和电脑之间轻松流转，并且有完整的加密与本地快照保护。</p>

<div class="figure-box">
  <img src="images/scene_sync.jpg" alt="多端同步与云端连接插画" />
  <div class="figure-caption">图 7-1：支持坚果云 WebDAV 云同步、局域网双机 Wi-Fi 自动同步与电脑直连传书。</div>
</div>

<div class="figure-box">
  <img src="images/ui_settings_overview.svg" alt="设置五大标签页功能总览" />
  <div class="figure-caption">图 7-2：「设置」五大标签页分工清晰，常用功能都能在两步之内找到。</div>
</div>

<h2>坚果云 WebDAV 同步与投递目录</h2>
<ul>
  <li>在「设置 → 安全」填入坚果云 WebDAV 地址、账号与应用密码，即可同步目录结构、阅读进度、书签笔记、音频校准锚点以及订阅设置。</li>
  <li><strong>省心的投递目录</strong>：往坚果云里的 <code>inbox/</code> 文件夹丢 TXT/MD/HTML，飞读同步时会自动收入「收件箱」并置顶；往 <code>The Daily/</code> 丢入文稿则自动进入专属目录，带日期的文件会按日期倒序排好。</li>
  <li><strong>可调大文件门槛</strong>：可设置云端同步文档大小上限，大部头电子书留给局域网传输，既省坚果云流量又更快。</li>
</ul>

<h2>同 Wi-Fi 自动同步与冲突处理</h2>
<p>如果你有手机和墨水屏两台设备，只要连着同一个 Wi-Fi 且<strong>都停留在目录界面</strong>，飞读就会自动发现彼此并同步文档、进度与笔记。如果两台设备都离线读过同一本书导致进度不一致，目录界面会弹出清晰的<strong>进度冲突选择窗</strong>，由你决定保留哪一边的进度。</p>

<h2>局域网网络磁盘 &amp; 电脑直连</h2>
<p>在「设置 → 工具」中，可一键开启<strong>局域网网络磁盘</strong>或<strong>电脑直连</strong>。在电脑浏览器打开屏幕显示的地址，就能直接上传大体积电子书、词库或整理文档，无需数据线。Wi-Fi 断开或长时间闲置后会自动关闭，省电又安全。</p>

<h2>加密、本地快照与回收站</h2>
<ul>
  <li><strong>文档加密</strong>：在目录底部选中文档点「锁」图标，即可加密保护；开启云同步时同样支持端到端加密。</li>
  <li><strong>本地备份快照</strong>：定期自动备份，也支持手动导出/恢复快照包，换新手机毫无压力。</li>
  <li><strong>回收站（30 天）</strong>：误删的文档或整个目录都能在「设置 → 回收」中单独恢复或整目录恢复；恢复的文档会回到原目录最前面（若原目录已删则回到未分类）。超过 30 天自动彻底清理。</li>
</ul>`
    ),
  },
  {
    id: 'ch08',
    href: 'ch08-tips-faq.xhtml',
    title: '附录：常见问题与实用口诀',
    inToc: true,
    content: wrapXhtml(
      '附录：常见问题与实用口诀',
      `<p class="eyebrow">APPENDIX · FAQ</p>
<h1>附录：常见问题与实用口诀</h1>

<h2>一分钟速查：遇到问题怎么办？</h2>
<table>
  <tr>
    <th style="width: 34%;">现象</th>
    <th>处理办法</th>
  </tr>
  <tr>
    <td>播客刚更新，怎么没看到文稿？</td>
    <td>部分节目官方稿晚于音频发布。飞读已自动加入待重试队列，过一会儿到「设置 → 抓取 → 播客」点击「立即更新」即可补抓。</td>
  </tr>
  <tr>
    <td>边听边读时走神了，音频播到当前页后面去了？</td>
    <td>不用手动拖进度条！直接点底部播放栏最右侧的 <span class="key">对齐</span>，飞读会根据翻页记住的锚点，立刻把音频拉回本页开头；若还差一两句，紧接着用「上句/下句」微调，下次还会更准。</td>
  </tr>
  <tr>
    <td>觉得翻页记住的锚点好像偏了？</td>
    <td>回目录选中该文档 → 点底部「回形针」→ <span class="key">重置校准</span>，清空旧锚点后正常边听边翻页重新积累即可。</td>
  </tr>
  <tr>
    <td>怎么暂停播客音频？</td>
    <td><strong>轻点屏幕中央</strong>即可在播放 / 暂停之间切换。</td>
  </tr>
  <tr>
    <td>AI 翻译长句偶尔被截断或漏词？</td>
    <td>优先选用能力更强的模型（如 <code>gemini-2.5-flash</code> 或 DeepSeek），在提示词里少写“忽略/仅在确实存在时”等过严限制。</td>
  </tr>
  <tr>
    <td>想把新导的书放到最前面？</td>
    <td>默认就是置顶的！若需微调位置，在目录里长按拖动，或用剪切/粘贴移动到目标目录。</td>
  </tr>
  <tr>
    <td>手误删了整份笔记或目录？</td>
    <td>立刻打开「设置 → 回收」，30 天内都能一键原样恢复。</td>
  </tr>
</table>

<h2>记牢这四句，飞读就彻底顺手了</h2>
<div class="callout">
  <p>1. <strong>播客听读</strong>：抓 Up First，点中央播停，走神了点「对齐」，一键拉回本页开头。</p>
  <p>2. <strong>查词翻译</strong>：生词点离线词典，长句习语划选翻译，长卡片自动展开整行翻。</p>
  <p>3. <strong>整理导入</strong>：新增默认放最前，订阅永远按日期；大书用 Wi-Fi 或电脑直连。</p>
  <p>4. <strong>安全安心</strong>：云端同步配坚果云，私密文档加把锁，定期快照不怕丢。</p>
</div>

<p style="margin-top: 2em; text-align: center; font-size: 0.9em; color: #767570;">—— 祝你在飞读里，安静地读、舒服地听 ——</p>`
    ),
  },
];

// ---------------------------------------------------------------------------
// OPF / NAV / NCX
// ---------------------------------------------------------------------------

const tocChapters = chapters.filter((c) => c.inToc);
const modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const bookId = 'urn:uuid:feiread-user-manual-2026-12-24';

const imageEntries = [
  { id: 'img-cover', href: 'images/cover.jpg', mediaType: 'image/jpeg', src: path.join(IMG_DIR, COVER_JPG), props: 'cover-image' },
  { id: 'img-scene-upfirst', href: 'images/scene_upfirst.jpg', mediaType: 'image/jpeg', src: path.join(IMG_DIR, SCENE_UPFIRST_JPG) },
  { id: 'img-scene-modes', href: 'images/scene_modes.jpg', mediaType: 'image/jpeg', src: path.join(IMG_DIR, SCENE_MODES_JPG) },
  { id: 'img-scene-sync', href: 'images/scene_sync.jpg', mediaType: 'image/jpeg', src: path.join(IMG_DIR, SCENE_SYNC_JPG) },
  { id: 'img-scene-translate', href: 'images/scene_translate.jpg', mediaType: 'image/jpeg', src: path.join(IMG_DIR, SCENE_TRANSLATE_JPG) },
  { id: 'img-scene-import', href: 'images/scene_import.jpg', mediaType: 'image/jpeg', src: path.join(IMG_DIR, SCENE_IMPORT_JPG) },
];

const svgEntries = [
  { id: 'svg-tree-upfirst', href: 'images/ui_tree_upfirst.svg', mediaType: 'image/svg+xml', content: svgTreeHome },
  { id: 'svg-podcast-upfirst', href: 'images/ui_podcast_upfirst.svg', mediaType: 'image/svg+xml', content: svgPodcastSubscribe },
  { id: 'svg-upfirst-player', href: 'images/ui_upfirst_player.svg', mediaType: 'image/svg+xml', content: svgUpFirstPlayer },
  { id: 'svg-alignment-diagram', href: 'images/ui_alignment_diagram.svg', mediaType: 'image/svg+xml', content: svgAlignmentDiagram },
  { id: 'svg-lookup-translate', href: 'images/ui_lookup_translate.svg', mediaType: 'image/svg+xml', content: svgLookupTranslate },
  { id: 'svg-import-bind', href: 'images/ui_import_bind.svg', mediaType: 'image/svg+xml', content: svgImportBind },
  { id: 'svg-settings-overview', href: 'images/ui_settings_overview.svg', mediaType: 'image/svg+xml', content: svgSettingsOverview },
];

const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>目录</title>
  <link rel="stylesheet" type="text/css" href="styles/manual.css" />
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol class="toc-list">
${tocChapters.map((c) => `      <li><a href="${c.href}">${esc(c.title)}</a></li>`).join('\n')}
    </ol>
  </nav>
  <nav epub:type="landmarks" id="landmarks" hidden="hidden">
    <ol>
      <li><a epub:type="cover" href="cover.xhtml">封面</a></li>
      <li><a epub:type="bodymatter" href="ch01-quick-start.xhtml">正文</a></li>
    </ol>
  </nav>
</body>
</html>`;

const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${bookId}" />
    <meta name="dtb:depth" content="1" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>飞读 FeiRead 使用说明书</text></docTitle>
  <docAuthor><text>飞读 FeiRead</text></docAuthor>
  <navMap>
${tocChapters
  .map(
    (c, idx) => `    <navPoint id="np-${idx + 1}" playOrder="${idx + 1}">
      <navLabel><text>${esc(c.title)}</text></navLabel>
      <content src="${c.href}" />
    </navPoint>`
  )
  .join('\n')}
  </navMap>
</ncx>`;

const manifestItems = [
  `    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />`,
  `    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />`,
  `    <item id="css" href="styles/manual.css" media-type="text/css" />`,
  ...chapters.map(
    (c) => `    <item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml" />`
  ),
  ...imageEntries.map(
    (img) =>
      `    <item id="${img.id}" href="${img.href}" media-type="${img.mediaType}"${
        img.props ? ` properties="${img.props}"` : ''
      } />`
  ),
  ...svgEntries.map(
    (s) => `    <item id="${s.id}" href="${s.href}" media-type="${s.mediaType}" />`
  ),
].join('\n');

const spineItems = chapters
  .map(
    (c) => `    <itemref idref="${c.id}"${c.id === 'cover' ? ' linear="yes"' : ''} />`
  )
  .join('\n');

const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${bookId}</dc:identifier>
    <dc:title>飞读 FeiRead 使用说明书</dc:title>
    <dc:creator>飞读 FeiRead</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:description>以 NPR Up First 为例手把手介绍飞读「边听边读」、翻页记锚点与「对齐」一键拉回原理，并图文并茂介绍阅读、查词、AI 翻译、导入、有声书与多端同步全部核心功能。</dc:description>
    <meta property="dcterms:modified">${modifiedIso}</meta>
    <meta name="cover" content="img-cover" />
  </metadata>
  <manifest>
${manifestItems}
  </manifest>
  <spine toc="ncx">
${spineItems}
  </spine>
  <guide>
    <reference type="cover" title="封面" href="cover.xhtml" />
    <reference type="toc" title="目录" href="nav.xhtml" />
    <reference type="text" title="正文" href="ch01-quick-start.xhtml" />
  </guide>
</package>`;

const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`;

// Build ZIP with mimetype FIRST and uncompressed (level: 0) per EPUB specification
const files = {};
files['mimetype'] = [strToU8('application/epub+zip'), { level: 0 }];
files['META-INF/container.xml'] = strToU8(containerXml);
files['OEBPS/content.opf'] = strToU8(contentOpf);
files['OEBPS/nav.xhtml'] = strToU8(navXhtml);
files['OEBPS/toc.ncx'] = strToU8(tocNcx);
files['OEBPS/styles/manual.css'] = strToU8(manualCss);

for (const c of chapters) {
  files[`OEBPS/${c.href}`] = strToU8(c.content);
}
for (const img of imageEntries) {
  files[`OEBPS/${img.href}`] = new Uint8Array(fs.readFileSync(img.src));
}
for (const s of svgEntries) {
  files[`OEBPS/${s.href}`] = strToU8(s.content);
}

const zipped = zipSync(files, { level: 6 });
fs.mkdirSync(path.dirname(OUT_PUBLIC), { recursive: true });
fs.writeFileSync(OUT_PUBLIC, zipped);
console.log(`Generated ${OUT_PUBLIC} (${(zipped.length / 1024).toFixed(1)} KB)`);
