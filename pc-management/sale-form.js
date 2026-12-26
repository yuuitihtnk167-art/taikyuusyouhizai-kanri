import { DEFAULT_SALE_MONTHS, restoresExcludedCosts, saleBreakdownAt, saleProgress, normalizePcSale, pcSaleSchedule, pcSaleItemWithRecord } from "../js/services/pc-sale.js?v=164";

// Confirm/cancel only edit the form draft. The existing Update button saves it.
export function createPcSaleForm({ form, getItem, setEndOfUseDate, onChange, itemLabel = "パーツ", calculateSchedule = pcSaleSchedule }) {
  const controls = form.querySelector("#pc-sale-controls");
  const result = form.querySelector("#pc-sale-result");
  const find = (name) => form.querySelector(`[data-sale="${name}"]`);
  const yen = (value) => new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY", maximumFractionDigits: 0 }).format(Math.trunc(value) || 0);
  let record = null;
  let editing = false;
  let enabled = false;

  function draft() {
    return {
      method: record ? record.method : "independent",
      date: find("date").value,
      amount: find("amount").value === "" ? NaN : Number(find("amount").value),
      months: Number(find("months").value),
      previousEndOfUseDate: record?.previousEndOfUseDate ?? getItem().endOfUseDate ?? "",
    };
  }

  function refresh() {
    controls.hidden = !enabled;
    find("entry").hidden = !editing;
    find("open").hidden = editing;
    find("remove").hidden = !record || editing;
    find("open").textContent = record ? "売却内容を変更" : "売却";
    find("open").setAttribute("aria-expanded", String(editing));
    const sale = editing ? draft() : record;
    const schedule = sale && calculateSchedule({ ...getItem(), sale });
    // An invalid installment input must stay visible so it can be corrected.
    const independent = sale?.method === "independent";
    const fallback = editing && !independent && !schedule && calculateSchedule({ ...getItem(), sale: { ...sale, months: 12 } });
    find("months-field").hidden = !independent && !(schedule ?? fallback)?.expired;
    find("confirm").disabled = !schedule;
    result.hidden = !enabled || (!editing && !record);
    find("error").textContent = editing && !schedule && find("amount").value !== "" ? "売却日・売却価格（0円以上の整数）・分割月数（1〜1200）を確認してください。" : "";
    find("formula").hidden = !editing || !schedule;
    find("summary").hidden = !schedule;
    if (!schedule) return;
    find("breakdown").hidden = !independent;
    find("after-label").textContent = independent ? "差引月額コスト" : "売却後の月額コスト（旧方式）";
    find("adjustment-label").textContent = independent ? "最終回の追加控除" : "調整分";
    if (independent) {
      const today = new Date();
      const progress = saleProgress(schedule, today);
      const preview = editing || today < schedule.sold;
      const amounts = saleBreakdownAt(schedule, preview ? schedule.sold : today);
      const last = new Date(schedule.deductionEnd);
      last.setDate(last.getDate() - 1);
      find("formula").textContent = `売却手取り ${yen(sale.amount)} ÷ ${schedule.months}回 → 通常の月額控除 ${yen(schedule.deduction)}`;
      find("sale-price").textContent = yen(sale.amount);
      find("balance-label").textContent = "未計上の売却手取り";
      find("balance").textContent = yen(progress.remaining);
      find("as-of").textContent = preview ? "売却月の内訳" : "現在の月額内訳";
      const purchaseLabel = getItem().additionalCosts?.some(cost => !cost.expenseDate) ? "購入（日付なし追加費用込み）" : "購入";
      find("components").textContent = `${purchaseLabel} ${yen(amounts.purchase)} ＋ 追加費用 ${yen(amounts.additional)} − 売却控除 ${yen(amounts.deduction)}`;
      find("after").textContent = `${yen(amounts.net)} /月`;
      find("adjustment").textContent = yen(schedule.remainder);
      find("period").textContent = `${sale.date}から${schedule.months}回（最終締め日 ${last.toLocaleDateString("ja-JP")}）。本日までの計上済み回数 ${progress.count}回。`;
      find("rounding").textContent = `通常は月${yen(schedule.deduction)}、最終回は${yen(schedule.finalDeduction)}を控除します。購入・追加費用は元の期間で計上します。`;
      return;
    }
    const accountedAdjustment = schedule.accounted - schedule.beforeMonthly * schedule.elapsed;
    const adjustmentTerm = accountedAdjustment ? ` ${accountedAdjustment < 0 ? "−" : "＋"} ${yen(Math.abs(accountedAdjustment))}（通常分の最終月調整）` : "";
    const accounted = getItem().additionalCosts?.some(cost => cost.expenseDate)
      ? yen(schedule.accounted)
      : `${yen(schedule.beforeMonthly)} × ${schedule.elapsed}か月${adjustmentTerm} ＝ ${yen(schedule.accounted)}`;
    find("formula").textContent = `計上済み：${accounted}\n残額：${yen(schedule.accounted + schedule.remaining)} − ${yen(schedule.accounted)} ＝ ${yen(schedule.remaining)}\n売却後月額：(${yen(schedule.remaining)} − ${yen(sale.amount)}) ÷ ${schedule.months}か月 → ${yen(schedule.monthly)}`;
    find("sale-price").textContent = yen(sale.amount);
    find("balance-label").textContent = schedule.balance < 0 ? "回収超過額" : "売却後の残金";
    find("balance").textContent = yen(Math.abs(schedule.balance));
    find("after").textContent = `${yen(schedule.monthly)} /月`;
    find("adjustment").textContent = yen(schedule.adjustment);
    const end = new Date(schedule.end.getFullYear(), schedule.end.getMonth(), schedule.end.getDate() - 1);
    find("period").textContent = `${sale.date}から${schedule.months}回（最終締め日 ${end.getFullYear()}/${end.getMonth() + 1}/${end.getDate()}）`;
    find("rounding").textContent = `調整分は${schedule.adjustment < 0 ? "最終月に差引" : "最終月に加算"}（最終月 ${yen(schedule.finalMonthly)} /月）。売却前の未計上の端数も含みます。`;
  }

  find("open").addEventListener("click", () => {
    editing = true;
    const now = new Date();
    find("date").value = record?.date ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    find("amount").value = record?.amount ?? "";
    find("months").value = record?.months ?? DEFAULT_SALE_MONTHS;
    refresh();
    find("amount").focus();
  });
  find("cancel").addEventListener("click", () => { editing = false; refresh(); });
  find("confirm").addEventListener("click", () => {
    const current = getItem();
    const next = draft();
    const schedule = calculateSchedule({ ...current, sale: next });
    if (!schedule) return;
    if (next.method === "independent") {
      const warnings = [];
      if (record && record.months !== next.months) {
        warnings.push(`売却計上期間を${record.months}回から${next.months}回に変更します。売却月まで遡って再計算し、過去の家計簿の集計結果も変わります。`);
      }
      if (!record && restoresExcludedCosts(schedule, current.endOfUseDate, new Date())) {
        warnings.push(`使用終了日（${current.endOfUseDate}）の後に除外された購入・追加費用を元の予定で再計上します。過去の家計簿の支出が増えます。`);
      }
      if (warnings.length && !window.confirm([...warnings, "この内容で決定しますか？"].join("\n"))) return;
    }
    const item = pcSaleItemWithRecord({ ...current, sale: record }, next);
    record = item.sale;
    setEndOfUseDate(item.endOfUseDate);
    editing = false;
    refresh();
    onChange();
  });
  find("remove").addEventListener("click", () => {
    const item = pcSaleItemWithRecord({ ...getItem(), sale: record }, null);
    record = null;
    editing = false;
    setEndOfUseDate(item.endOfUseDate);
    refresh();
    onChange();
  });
  for (const name of ["date", "amount", "months"]) find(name).addEventListener("input", refresh);

  return {
    refresh,
    setItem(item) { record = normalizePcSale(item?.sale); enabled = Boolean(item?.id); editing = false; refresh(); },
    getSale() { return record ? { ...record } : null; },
    validationError() {
      if (editing) return "売却内容の「決定」または「キャンセル」を押してから更新してください。";
      if (record && !calculateSchedule({ ...getItem(), sale: record })) return "購入日・使用予定年数・追加費用と売却内容を確認してください。";
      if (record && (!getItem().endOfUseDate || getItem().endOfUseDate > record.date)) return `売却した${itemLabel}の使用終了日は、売却日以前にしてください。`;
      return null;
    },
  };
}
