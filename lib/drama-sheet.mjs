// 短剧周表。列顺序沿用旧表。「爆款(>20万)」只算浏览超过 20 万。已有行不改，只追加。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { line } from './csv.mjs';
import { buildReport, dramaViralText } from './reports.mjs';
import { readZip, writeZip } from './zip.mjs';

export const WEEK_COLUMNS = ['周期(统计窗口)', '账号', '当前粉丝量', '实际周浏览量', '实际周涨粉量', '实际发布数量', '当周曝光最高发布链接', '浏览量', '点赞', '转发', '评论', '收藏', '爆款(>20万)', '问题分析', '调整措施'];
export const SNAP_COLUMNS = ['date', 'time', 'account', 'user id', 'followers'];
const DRAMA_ORDER = ['abdallahmbasha8', 'AlpitJ', 'Abhinan94937301', 'abdullsmart1'];
const templateRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../templates');

function xmlText(value) {
  return String(value ?? '').replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char]));
}

function decodeXml(value) {
  return String(value).replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function accountLabel(row) {
  return row.displayName ? `${row.displayName} @${row.handle}` : `@${row.handle}`;
}

function sheetNumber(value) {
  return typeof value === 'number' ? value : '未获取';
}

export function dramaWeekRows(db, now = new Date()) {
  const report = buildReport(db, 'week', now);
  const rows = report.rows.filter(row => row.group === '短剧').sort((a, b) => {
    const left = DRAMA_ORDER.indexOf(a.handle);
    const right = DRAMA_ORDER.indexOf(b.handle);
    if (left === -1 && right === -1) return a.handle.localeCompare(b.handle);
    if (left === -1) return 1;
    if (right === -1) return -1;
    return left - right;
  });
  return rows.map(row => {
    const top = row.top;
    return {
      '周期(统计窗口)': report.label,
      '账号': accountLabel(row),
      '当前粉丝量': sheetNumber(row.followers),
      '实际周浏览量': row.posts.total ? sheetNumber(row.impressions) : 0,
      '实际周涨粉量': row.growth,
      '实际发布数量': row.posts.total,
      '当周曝光最高发布链接': top?.url || '',
      '浏览量': top ? top.impressions : '',
      '点赞': top ? sheetNumber(top.likes) : '',
      '转发': top ? sheetNumber(top.reposts) : '',
      '评论': top ? sheetNumber(top.replies) : '',
      '收藏': top ? sheetNumber(top.bookmarks) : '',
      '爆款(>20万)': dramaViralText(row.impressionValues || []),
      '问题分析': '',
      '调整措施': '',
    };
  });
}

function shanghaiStamp(iso) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const pick = (type) => parts.find(item => item.type === type).value;
  return { date: `${pick('year')}-${pick('month')}-${pick('day')}`, time: `${pick('hour')}:${pick('minute')}` };
}

export function dramaSnapshotRows(db) {
  const accounts = db.prepare(`SELECT handle, display_name, user_id FROM watchlist WHERE enabled=1 AND list='matrix' AND "group"='短剧'`).all();
  const rows = [];
  for (const account of accounts) {
    const snaps = db.prepare(`SELECT fetched_at, followers, user_id FROM account_snapshots WHERE handle=? AND followers IS NOT NULL ORDER BY fetched_at`).all(account.handle);
    for (const snap of snaps) {
      const stamp = shanghaiStamp(snap.fetched_at);
      rows.push({
        date: stamp.date,
        time: stamp.time,
        account: account.display_name ? `${account.display_name} @${account.handle}` : `@${account.handle}`,
        'user id': snap.user_id || account.user_id || '',
        followers: snap.followers,
      });
    }
  }
  return rows;
}

function parseRows(xml) {
  const rows = [];
  const rowRe = /<row\b[^>]*\br="(\d+)"[^>]*>([\s\S]*?)<\/row>/g;
  let match;
  while ((match = rowRe.exec(xml))) {
    const cells = {};
    const cellRe = /<c\b[^>]*\br="([A-Z]+)\d+"[^>]*>([\s\S]*?)<\/c>/g;
    let cell;
    while ((cell = cellRe.exec(match[2]))) {
      const text = cell[2].match(/<t[^>]*>([\s\S]*?)<\/t>/);
      const number = cell[2].match(/<v>([\s\S]*?)<\/v>/);
      cells[cell[1]] = text ? decodeXml(text[1]) : number ? number[1] : '';
    }
    rows.push({ index: Number(match[1]), cells });
  }
  return rows;
}

function stylesFor(index) {
  const gray = index % 2 === 0;
  return { center: gray ? 2 : 6, left: gray ? 3 : 7, num: gray ? 4 : 8, link: gray ? 5 : 9 };
}

function cellXml(ref, style, value, numeric) {
  if (numeric) return `<c r="${ref}" s="${style}" t="n"><v>${value}</v></c>`;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value ?? '')}</t></is></c>`;
}

function isNumericCell(value) {
  return typeof value === 'number';
}

function weeklyRowXml(index, row) {
  const style = stylesFor(index);
  const columns = WEEK_COLUMNS.map(name => row[name]);
  const numeric = new Set([2, 3, 4, 5, 7, 8, 9, 10, 11]);
  const letters = 'ABCDEFGHIJKLMNO';
  return `<row r="${index}" ht="32" customHeight="1">${columns.map((value, column) => {
    const letter = letters[column];
    const useNumber = numeric.has(column) && isNumericCell(value);
    const look = column === 6 && String(value).startsWith('https://') ? style.link : (column === 1 || column === 13 || column === 14 ? style.left : (useNumber ? style.num : style.center));
    return cellXml(`${letter}${index}`, look, useNumber ? value : (value ?? ''), useNumber);
  }).join('')}</row>`;
}

function snapshotRowXml(index, row) {
  const style = stylesFor(index);
  const values = [row.date, row.time, row.account, row['user id'], row.followers];
  const letters = 'ABCDE';
  return `<row r="${index}" ht="22" customHeight="1">${values.map((value, column) => {
    const useNumber = column === 4 && isNumericCell(value);
    const look = column === 2 ? style.left : (useNumber ? style.num : style.center);
    return cellXml(`${letters[column]}${index}`, look, useNumber ? value : (value ?? ''), useNumber);
  }).join('')}</row>`;
}

const WEEK_COLS = '<cols><col width="22" customWidth="1" min="1" max="1"/><col width="30" customWidth="1" min="2" max="2"/><col width="12" customWidth="1" min="3" max="3"/><col width="14" customWidth="1" min="4" max="4"/><col width="22" customWidth="1" min="5" max="5"/><col width="14" customWidth="1" min="6" max="6"/><col width="62" customWidth="1" min="7" max="7"/><col width="10" customWidth="1" min="8" max="8"/><col width="8" customWidth="1" min="9" max="9"/><col width="8" customWidth="1" min="10" max="10"/><col width="8" customWidth="1" min="11" max="11"/><col width="8" customWidth="1" min="12" max="12"/><col width="14" customWidth="1" min="13" max="13"/><col width="52" customWidth="1" min="14" max="14"/><col width="52" customWidth="1" min="15" max="15"/></cols>';
const SNAP_COLS = '<cols><col width="14" customWidth="1" min="1" max="1"/><col width="10" customWidth="1" min="2" max="2"/><col width="30" customWidth="1" min="3" max="3"/><col width="24" customWidth="1" min="4" max="4"/><col width="12" customWidth="1" min="5" max="5"/></cols>';

function headerRow(columns) {
  return `<row r="1" ht="28" customHeight="1">${columns.map((name, index) => `<c r="${'ABCDEFGHIJKLMNO'[index]}1" s="1" t="inlineStr"><is><t>${xmlText(name)}</t></is></c>`).join('')}</row>`;
}

function worksheet({ cols, dimension, rows, filter, hyperlinks = '' }) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><outlinePr summaryBelow="1" summaryRight="1"/></sheetPr><dimension ref="${dimension}"/><sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A1" sqref="A1"/></sheetView></sheetViews><sheetFormatPr baseColWidth="8" defaultRowHeight="15"/>${cols}<sheetData>${rows}</sheetData><autoFilter ref="${filter}"/>${hyperlinks}<pageMargins left="0.75" right="0.75" top="1" bottom="1" header="0.5" footer="0.5"/></worksheet>`;
}

function blankFiles() {
  const read = (name) => fs.readFileSync(path.join(templateRoot, name));
  const files = new Map();
  files.set('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`);
  files.set('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml" Id="rId1"/><Relationship Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml" Id="rId2"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml" Id="rId3"/></Relationships>`);
  files.set('docProps/core.xml', read('docProps/core.xml'));
  files.set('docProps/app.xml', read('docProps/app.xml'));
  files.set('xl/styles.xml', read('xl/styles.xml'));
  files.set('xl/theme/theme1.xml', read('xl/theme/theme1.xml'));
  files.set('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml" Id="rId1"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml" Id="rId2"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml" Id="rId3"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml" Id="rId4"/></Relationships>`);
  files.set('xl/workbook.xml', workbookXml(1, 1));
  files.set('xl/worksheets/sheet1.xml', worksheet({ cols: WEEK_COLS, dimension: 'A1:O1', rows: headerRow(WEEK_COLUMNS), filter: 'A1:O1' }));
  files.set('xl/worksheets/sheet2.xml', worksheet({ cols: SNAP_COLS, dimension: 'A1:E1', rows: headerRow(SNAP_COLUMNS), filter: 'A1:E1' }));
  return files;
}

function workbookXml(weekLast, snapLast) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="周报" sheetId="1" r:id="rId1"/><sheet name="粉丝快照" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'周报'!$A$1:$O$${weekLast}</definedName><definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">'粉丝快照'!$A$1:$E$${snapLast}</definedName></definedNames></workbook>`;
}

function insertRows(xml, rowXml, lastColumn, lastRow) {
  const next = xml.includes('</sheetData>') ? xml.replace('</sheetData>', `${rowXml}</sheetData>`) : xml;
  return next
    .replace(/<dimension ref="[^"]+"/, `<dimension ref="A1:${lastColumn}${lastRow}"`)
    .replace(/<autoFilter ref="[^"]+"/, `<autoFilter ref="A1:${lastColumn}${lastRow}"`);
}

function hyperlinkBlock(urls) {
  if (!urls.length) return { xml: '', rels: '' };
  const rels = urls.map((url, index) => `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlText(url.url)}" TargetMode="External" Id="rId${url.id}"/>`).join('');
  const links = urls.map(url => `<hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ref="${url.ref}" r:id="rId${url.id}"/>`).join('');
  return {
    xml: `<hyperlinks>${links}</hyperlinks>`,
    rels: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
  };
}

function existingHyperlinks(xml, relsXml) {
  const urls = [];
  const rels = new Map();
  const relRe = /Id="(rId\d+)"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="(rId\d+)"/g;
  let rel;
  while (relsXml && (rel = relRe.exec(relsXml))) {
    const id = rel[1] || rel[4];
    const target = rel[2] || rel[3];
    rels.set(id, decodeXml(target));
  }
  const linkRe = /ref="([A-Z]+\d+)"[^>]*r:id="(rId\d+)"|r:id="(rId\d+)"[^>]*ref="([A-Z]+\d+)"/g;
  let link;
  while ((link = linkRe.exec(xml))) {
    const ref = link[1] || link[4];
    const id = link[2] || link[3];
    if (rels.has(id)) urls.push({ ref, id: Number(id.slice(3)), url: rels.get(id) });
  }
  return urls;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { cell += '"'; index += 1; }
        else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (char !== '\r') cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export function exportDramaSheet({ db, file, now = new Date() } = {}) {
  const weekly = dramaWeekRows(db, now);
  const snapshots = dramaSnapshotRows(db);
  const files = fs.existsSync(file) ? readZip(fs.readFileSync(file)) : blankFiles();
  const sheet1 = files.get('xl/worksheets/sheet1.xml').toString('utf8');
  const sheet2 = files.get('xl/worksheets/sheet2.xml').toString('utf8');
  const existingWeek = parseRows(sheet1);
  const existingSnap = parseRows(sheet2);
  const weekKeys = new Set(existingWeek.slice(1).map(row => `${row.cells.A}\t${row.cells.B}`));
  const snapKeys = new Set(existingSnap.slice(1).map(row => `${row.cells.A}\t${row.cells.B}\t${row.cells.C}`));
  const freshWeek = weekly.filter(row => !weekKeys.has(`${row['周期(统计窗口)']}\t${row['账号']}`));
  const freshSnap = snapshots.filter(row => !snapKeys.has(`${row.date}\t${row.time}\t${row.account}`));
  let weekXml = sheet1;
  let lastWeek = existingWeek.at(-1)?.index || 1;
  const links = existingHyperlinks(sheet1, files.get('xl/worksheets/_rels/sheet1.xml.rels')?.toString('utf8') || '');
  let nextRel = links.reduce((max, item) => Math.max(max, item.id), 0);
  for (const row of freshWeek) {
    lastWeek += 1;
    weekXml = insertRows(weekXml, weeklyRowXml(lastWeek, row), 'O', lastWeek);
    if (String(row['当周曝光最高发布链接']).startsWith('https://')) {
      nextRel += 1;
      links.push({ ref: `G${lastWeek}`, id: nextRel, url: row['当周曝光最高发布链接'] });
    }
  }
  weekXml = weekXml.replace(/<hyperlinks[\s\S]*?<\/hyperlinks>/, '');
  const linked = hyperlinkBlock(links);
  if (linked.xml) weekXml = weekXml.replace('<pageMargins', `${linked.xml}<pageMargins`);
  let snapXml = sheet2;
  let lastSnap = existingSnap.at(-1)?.index || 1;
  for (const row of freshSnap) {
    lastSnap += 1;
    snapXml = insertRows(snapXml, snapshotRowXml(lastSnap, row), 'E', lastSnap);
  }
  files.set('xl/worksheets/sheet1.xml', weekXml);
  files.set('xl/worksheets/sheet2.xml', snapXml);
  if (linked.rels) files.set('xl/worksheets/_rels/sheet1.xml.rels', linked.rels);
  else files.delete('xl/worksheets/_rels/sheet1.xml.rels');
  const book = files.get('xl/workbook.xml').toString('utf8');
  const updatedBook = /definedName/.test(book)
    ? book.replace(/'周报'!\$A\$1:\$O\$\d+/, `'周报'!$A$1:$O$${lastWeek}`).replace(/'粉丝快照'!\$A\$1:\$E\$\d+/, `'粉丝快照'!$A$1:$E$${lastSnap}`)
    : workbookXml(lastWeek, lastSnap);
  files.set('xl/workbook.xml', updatedBook);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, writeZip([...files.entries()]));
  const csvFile = file.replace(/\.xlsx$/i, '.csv');
  writeCsv(csvFile, freshWeek);
  return { file, csv: csvFile, added: freshWeek.length, snapshots: freshSnap.length, label: weekly[0]?.['周期(统计窗口)'] || '' };
}

function writeCsv(csvFile, freshWeek) {
  if (!freshWeek.length && fs.existsSync(csvFile)) return;
  if (!fs.existsSync(csvFile)) {
    const header = WEEK_COLUMNS.join(',');
    const body = freshWeek.map(row => line(WEEK_COLUMNS, row));
    fs.writeFileSync(csvFile, [header, ...body].join('\r\n') + (body.length ? '\r\n' : '\r\n'));
    return;
  }
  const existing = parseCsv(fs.readFileSync(csvFile, 'utf8'));
  const keys = new Set(existing.slice(1).map(row => `${row[0]}\t${row[1]}`));
  const extra = freshWeek.filter(row => !keys.has(`${row['周期(统计窗口)']}\t${row['账号']}`));
  if (!extra.length) return;
  const suffix = extra.map(row => line(WEEK_COLUMNS, row)).join('\r\n');
  const current = fs.readFileSync(csvFile, 'utf8');
  fs.writeFileSync(csvFile, `${current.replace(/\s*$/, '')}\r\n${suffix}\r\n`);
}

export function readDramaSheet(file) {
  const files = readZip(fs.readFileSync(file));
  const week = parseRows(files.get('xl/worksheets/sheet1.xml').toString('utf8'));
  const snaps = parseRows(files.get('xl/worksheets/sheet2.xml').toString('utf8'));
  const toObjects = (rows, columns) => rows.slice(1).map(row => {
    const object = {};
    columns.forEach((name, index) => { object[name] = row.cells['ABCDEFGHIJKLMNO'[index]] ?? ''; });
    return object;
  });
  return { weekly: toObjects(week, WEEK_COLUMNS), snapshots: toObjects(snaps, SNAP_COLUMNS) };
}
