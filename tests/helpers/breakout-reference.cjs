// Frozen pre-optimization algorithm for differential tests and benchmarks.
const number = value => value === null || value === undefined || value === ''
  ? null : Number.isFinite(Number(value)) ? Number(value) : null;
function mean(values) {
  const valid = values.map(number).filter(value => value !== null);
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
}
module.exports = function reference(history = []) {
  const rows = history.filter(item => number(item?.close) !== null);
  if (rows.length < 23) return {confirmed:false, barsSinceBreakout:null, priorPullbackCount:null};
  const currentIndex = rows.length - 1;
  for (let index = currentIndex - 1; index >= Math.max(20, currentIndex - 15); index--) {
    const previous = rows.slice(index - 20, index);
    const previousHigh = Math.max(...previous.map(item => Number(item.close)));
    const volumes = previous.map(item => number(item.volume)).filter(item => item !== null);
    if (volumes.length < 15) continue;
    const average = mean(volumes), volume = number(rows[index].volume);
    const ratio = average > 0 && volume !== null ? volume / average : null;
    if (!(rows[index].close > previousHigh) || !(ratio >= 1.5 && ratio <= 4)) continue;
    let priorPullbackCount = 0;
    for (let cursor = index + 1; cursor < currentIndex; cursor++) {
      const ma20 = mean(rows.slice(0, cursor + 1).slice(-20).map(item => item.close));
      if (ma20 > 0 && rows[cursor].close >= ma20 * .98 && rows[cursor].close <= ma20 * 1.04) priorPullbackCount++;
    }
    return {confirmed:true, breakoutDate:String(rows[index].date || ''), breakoutLevel:previousHigh,
      breakoutClose:Number(rows[index].close), breakoutVolumeRatio:ratio,
      barsSinceBreakout:currentIndex - index, priorPullbackCount};
  }
  return {confirmed:false, barsSinceBreakout:null, priorPullbackCount:null};
};
