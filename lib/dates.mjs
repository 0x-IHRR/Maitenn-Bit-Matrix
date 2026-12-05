// 从麦田 editorial.mjs 复制的日期函数。页面和库里的时间都按上海时间理解，库存 UTC。
const SHANGHAI_DATE_FMT = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

export function shanghaiDate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return SHANGHAI_DATE_FMT.format(date);
}
