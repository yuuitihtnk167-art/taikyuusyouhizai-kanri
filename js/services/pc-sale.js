import { accountingSummaryReference, monthlySummaryReference, dateMonthPosition } from "./monthly-summary.js?v=158";
import { getMonthlySummarySettings, shouldExcludeUnderusedMonthlyCost } from "./app-settings.js";

// All installments use the same accounting periods as the dashboard, including holidays.
export function periodAt(date) {
  return accountingSummaryReference(dateMonthPosition(date)).selectedMonth;
}

function closingDate(period) {
  return monthlySummaryReference(period, { ...getMonthlySummarySettings(), mode: "monthly" }).date;
}

function followingDay(date) {
  const result = new Date(date);
  result.setDate(result.getDate() + 1);
  return result;
}

export function endOfPeriod(period) {
  return followingDay(closingDate(period));
}

function lastPeriodOnOrBefore(date) {
  const period = periodAt(date);
  return closingDate(period) <= date ? period : period - 1;
}

// Sale amounts are net proceeds. Only the explicit update action persists them.
export function saleDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3]) ? date : null;
}

function addMonths(date, months) {
  const first = new Date(date.getFullYear(), date.getMonth() + months, 1);
  return new Date(first.getFullYear(), first.getMonth(), Math.min(date.getDate(), new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()));
}

export const DEFAULT_SALE_MONTHS = 120;

export function normalizePcSale(value) {
  if (!value || !saleDate(value.date) || !Number.isSafeInteger(value.amount) || value.amount < 0) return null;
  const independent = value.method === "independent";
  const months = Number(value.months ?? (independent ? DEFAULT_SALE_MONTHS : 12));
  if (!Number.isInteger(months) || months < 1 || months > 1200) return null;
  return { ...(independent ? { method: "independent" } : {}), date: value.date, amount: value.amount, months, previousEndOfUseDate: String(value.previousEndOfUseDate ?? "") };
}

export function pcCostSchedule(item) {
  const purchased = saleDate(item.purchaseDate);
  const price = Number(item.purchasePrice ?? item.price);
  const months = Number(item.yearsOfUse) * 12;
  if (!purchased || !Number.isSafeInteger(price) || price < 0 || !Number.isInteger(months) || months < 1 || months > 1200) return null;
  // Records created before this policy retain their historical rounded monthly amount.
  const monthly = item.monthlyCostRounding === "truncate-final" ? Math.trunc(price / months) : Math.round(price / months);
  const firstPeriod = periodAt(purchased);
  const plannedEnd = addMonths(purchased, months);
  // Legacy items retain their original inclusive end date and actual number of billed periods.
  const finalPeriod = item.monthlyCostRounding === "truncate-final" ? firstPeriod + months - 1 : lastPeriodOnOrBefore(plannedEnd);
  const installments = finalPeriod - firstPeriod + 1;
  const adjustment = price - monthly * installments;
  const end = followingDay(item.monthlyCostRounding === "truncate-final" ? closingDate(finalPeriod) : plannedEnd);
  return { purchased, price, months, installments, firstPeriod, finalPeriod, plannedEnd, monthly, adjustment, finalMonthly: monthly + adjustment, end };
}

export function pcCostMonthlyCostAt(item, date) {
  const schedule = pcCostSchedule(item);
  if (!schedule) return null;
  if (date < schedule.purchased || date >= schedule.end) return 0;
  return periodAt(date) >= schedule.finalPeriod ? schedule.finalMonthly : schedule.monthly;
}

export function pcSaleSchedule(item, additionalSchedules = []) {
  const sale = normalizePcSale(item.sale);
  const purchased = saleDate(item.purchaseDate);
  const sold = sale && saleDate(sale.date);
  const price = Number(item.purchasePrice ?? item.price);
  const plannedMonths = Number(item.yearsOfUse) * 12;
  if (!sale || !purchased || sold < purchased || !Number.isSafeInteger(price) || price < 0 || !Number.isInteger(plannedMonths) || plannedMonths < 1 || plannedMonths > 1200) return null;
  const cost = pcCostSchedule(item);
  const firstPeriod = periodAt(sold);
  if (additionalSchedules.some(schedule => schedule.start > sold)) return null;
  const lastPeriod = Math.max(cost.finalPeriod, ...additionalSchedules.map(schedule => schedule.finalPeriod));
  const expired = firstPeriod > lastPeriod;
  if (sale.method === "independent") {
    const months = sale.months;
    const finalPeriod = firstPeriod + months - 1;
    const deduction = Math.trunc(sale.amount / months);
    const remainder = sale.amount - deduction * months;
    // The dashboard must stay active until all three schedules have finished.
    const deductionEnd = endOfPeriod(finalPeriod);
    const end = new Date(Math.max(deductionEnd, cost.end, ...additionalSchedules.map(entry => entry.end)));
    return {
      sale, purchased, sold, firstPeriod, finalPeriod, months, expired, deductionEnd, end,
      cost, additionalSchedules, deduction, remainder, finalDeduction: deduction + remainder,
    };
  }
  const months = expired ? sale.months : lastPeriod - firstPeriod + 1;
  let paidThrough = firstPeriod - 1;
  const beforeSale = pcItemBeforeSale(item);
  const ended = saleDate(beforeSale.endOfUseDate);
  if (ended && shouldExcludeUnderusedMonthlyCost()) paidThrough = Math.min(paidThrough, lastPeriodOnOrBefore(ended));
  const elapsed = Math.max(0, Math.min(paidThrough, cost.finalPeriod) - cost.firstPeriod + 1);
  const beforeMonthly = cost.monthly;
  // An expired plan has already included its final adjustment; never charge it twice.
  const baseAccounted = paidThrough >= cost.finalPeriod ? price : beforeMonthly * elapsed;
  const accounted = additionalSchedules.reduce((total, schedule) => {
    if (paidThrough >= schedule.finalPeriod) return total + schedule.price;
    return total + schedule.monthly * Math.max(0, paidThrough - schedule.firstPeriod + 1);
  }, baseAccounted);
  const totalPrice = additionalSchedules.reduce((total, schedule) => total + schedule.price, price);
  const remaining = totalPrice - accounted;
  const balance = remaining - sale.amount;
  const monthly = Math.trunc(balance / months);
  const adjustment = balance - monthly * months;
  const finalMonthly = balance - monthly * (months - 1);
  const finalPeriod = firstPeriod + months - 1;
  const end = followingDay(closingDate(finalPeriod));
  return { sale, purchased, sold, end, firstPeriod, finalPeriod, expired, elapsed, months, beforeMonthly, accounted, remaining, balance, monthly, adjustment, finalMonthly };
}

export function saleBreakdownAt(schedule, date) {
  const period = periodAt(date);
  const installment = entry => {
    if (period < entry.firstPeriod || period > entry.finalPeriod || date < (entry.start ?? entry.purchased)) return 0;
    return period === entry.finalPeriod ? entry.finalMonthly : entry.monthly;
  };
  const purchase = installment(schedule.cost);
  const additional = schedule.additionalSchedules.reduce((sum, entry) => sum + installment(entry), 0);
  const deduction = date < schedule.sold || period > schedule.finalPeriod ? 0
    : period === schedule.finalPeriod ? schedule.finalDeduction : schedule.deduction;
  return { purchase, additional, deduction, net: purchase + additional - deduction };
}

export function saleProgress(schedule, today) {
  const through = lastPeriodOnOrBefore(today);
  const count = Math.max(0, Math.min(schedule.months, through - schedule.firstPeriod + 1));
  const remaining = count === schedule.months ? 0 : schedule.sale.amount - count * schedule.deduction;
  return { count, remaining };
}

export function restoresExcludedCosts(schedule, endOfUseDate, today) {
  const ended = saleDate(endOfUseDate);
  if (!ended || ended >= schedule.sold || !shouldExcludeUnderusedMonthlyCost()) return false;
  const through = lastPeriodOnOrBefore(today);
  const firstExcluded = lastPeriodOnOrBefore(ended) + 1;
  return [schedule.cost, ...schedule.additionalSchedules].some(entry =>
    entry.price > 0 && Math.max(firstExcluded, entry.firstPeriod) <= Math.min(through, entry.finalPeriod));
}

export function pcSaleMonthlyCostAt(item, date, schedule = pcSaleSchedule(item)) {
  if (!schedule || date < schedule.sold) return null;
  if (date >= schedule.end) return 0;
  if (schedule.sale.method === "independent") return saleBreakdownAt(schedule, date).net;
  return periodAt(date) === schedule.finalPeriod ? schedule.finalMonthly : schedule.monthly;
}

export function dateFromMonthPosition(position) {
  const month = Math.floor(position);
  const year = Math.floor(month / 12);
  const days = new Date(year, month - year * 12 + 1, 0).getDate();
  return new Date(year, month - year * 12, Math.min(days, 1 + Math.round((position - month) * days)));
}

export function pcSaleItemWithRecord(item, sale) {
  const previous = normalizePcSale(item.sale);
  const originalEnd = previous?.previousEndOfUseDate ?? item.endOfUseDate ?? "";
  let endOfUseDate = item.endOfUseDate ?? "";
  // Restore only the end date that the sale itself supplied, preserving manual dates.
  if (previous && endOfUseDate === previous.date) endOfUseDate = originalEnd;
  if (!sale) return { ...item, sale: null, endOfUseDate };
  const record = normalizePcSale({ ...sale, method: previous ? previous.method : "independent", previousEndOfUseDate: originalEnd });
  if (!record || !pcSaleSchedule({ ...item, sale: record })) throw new Error("売却日・売却価格・使用予定期間を確認してください。");
  if (!endOfUseDate || endOfUseDate > record.date) endOfUseDate = record.date;
  return { ...item, sale: record, endOfUseDate };
}

export function pcItemBeforeSale(item) {
  const sale = normalizePcSale(item.sale);
  if (sale?.method === "independent") return { ...item, sale: null, endOfUseDate: "" };
  return { ...item, sale: null, endOfUseDate: sale && item.endOfUseDate === sale.date ? sale.previousEndOfUseDate : item.endOfUseDate };
}
