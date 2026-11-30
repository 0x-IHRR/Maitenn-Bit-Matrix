// 从麦田 export 复制的 CSV 单元格转义。第①步还没有导出。
export function cell(value) {
  if (value == null) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function line(columns, row) {
  return columns.map(key => cell(row[key])).join(',');
}
