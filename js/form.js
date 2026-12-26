import { enhanceExpandableTextarea } from "./services/expandable-text.js?v=168";
import {
  validateItem,
  createId,
  normalizeAdditionalCosts,
  calculateAdditionalCostTotal,
  normalizeCategory,
  CATEGORY_OPTIONS,
  DEFAULT_CATEGORY,
  decodePcManagementModel,
  decodePcPartMemo,
  firebaseErrorMessage,
  formatCurrency,
  pcManagementModelDisplayText,
  pcPartMemoDisplayText,
} from "./common.js?v=166";
import { isLocalMode } from "./platform/local-db.js";
import { onAuthChanged, registerServiceWorker } from "./services/auth.js";
import { shouldExcludeUnderusedMonthlyCost } from "./services/app-settings.js";
import { loadItem, saveItem } from "./storage/durable-items/service.js?v=166";

import { createPcSaleForm } from "../pc-management/sale-form.js?v=166";
import { saleDate } from "./services/pc-sale.js?v=166";
import {
  additionalCostNeedsDuration, durableAdditionalCostSchedules, durableCostSchedule,
  durableMonthlyCostAt, durableSaleSchedule,
} from "./services/durable-cost.js?v=166";

const EDITING_ITEM_ID_KEY = "monthlyApplianceBook.editingItemId";
const FROM_HIDDEN = new URLSearchParams(window.location.search).get("from") === "hidden";
const LIST_URL = FROM_HIDDEN ? "hidden.html" : "list.html";
const PC_TOTAL_ITEM_NAME = "\u30d1\u30bd\u30b3\u30f3\u7dcf\u8cbb\u7528";
const PC_TOTAL_CATEGORY = "information_device";
const HIDDEN_TIMELINE_NOTICE_MESSAGE = "非表示でも使用年数が未達の場合は加算されます。";

const authError = document.getElementById("auth-error");
const toListButton = document.getElementById("to-list-button");
const form = document.getElementById("item-form");
const formPanel = document.getElementById("form-panel");
const formError = document.getElementById("form-error");
const submitButton = document.getElementById("submit-button");
const pcReflectButton = document.getElementById("pc-reflect-button");
const useFormDataButton = document.getElementById("use-form-data-button");

const idInput = document.getElementById("item-id");
const nameInput = document.getElementById("name");
const modelInput = document.getElementById("model");
const categoryInput = document.getElementById("category");
const purchaseDateInput = document.getElementById("purchase-date");
const purchasePriceInput = document.getElementById("purchase-price");
const yearsOfUseInput = document.getElementById("years-of-use");
const endOfUseDateInput = document.getElementById("end-of-use-date");
const memoInput = document.getElementById("memo");
const resetMemoPreview = enhanceExpandableTextarea(memoInput);
const hideFromTimelineInput = document.getElementById("hide-from-timeline");
const addCostButton = document.getElementById("add-cost-button");
const additionalCostList = document.getElementById("additional-cost-list");
const calculationTotal = document.getElementById("calculation-total");
const calculationMonthlyCost = document.getElementById("calculation-monthly-cost");
const calculationMonthlyCompleted = document.getElementById("calculation-monthly-completed");

function sessionStorageGetItem(key) {
  try {
    return sessionStorage.getItem(key);
  } catch (_error) {
    return null;
  }
}

function sessionStorageSetItem(key, value) {
  try {
    sessionStorage.setItem(key, value);
  } catch (_error) {
    // Session storage is best-effort only.
  }
}

function sessionStorageRemoveItem(key) {
  try {
    sessionStorage.removeItem(key);
  } catch (_error) {
    // Session storage is best-effort only.
  }
}

function shouldShowHiddenTimelineNotice(item) {
  return Boolean(item.hideFromTimeline);
}

function showHiddenTimelineNoticeDialog() {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "item-name-dialog";
    dialog.innerHTML = `
      <article class="item-name-dialog-card">
        <p class="dialog-item-meta">${HIDDEN_TIMELINE_NOTICE_MESSAGE}</p>
        <div class="dialog-actions">
          <button type="button" class="primary-button">OK</button>
        </div>
      </article>
    `;

    const closeButton = dialog.querySelector("button");
    const closeDialog = () => {
      dialog.close();
    };

    closeButton.addEventListener("click", closeDialog);
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve();
    }, { once: true });

    document.body.appendChild(dialog);
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    closeButton.focus();
  });
}

const state = {
  uid: null,
  editingId: new URLSearchParams(window.location.search).get("id") || sessionStorageGetItem(EDITING_ITEM_ID_KEY),
  assetReferenceItemId: "",
  assetReferenceItemCode: "",
  excludeFromSummary: false,
  pcManagementLinked: false,
  monthlyCostRounding: null,
  isDirty: false,
  isBusy: false,
};

function updatePcReflectButton() {
  const canReflect =
    !state.pcManagementLinked &&
    nameInput.value.trim() === PC_TOTAL_ITEM_NAME &&
    categoryInput.value === PC_TOTAL_CATEGORY;
  if (pcReflectButton) pcReflectButton.hidden = !canReflect;
  if (useFormDataButton) {
    useFormDataButton.hidden = !(state.editingId && state.pcManagementLinked);
  }
}

function populateCategorySelect() {
  categoryInput.innerHTML = "";
  for (const category of CATEGORY_OPTIONS) {
    const option = document.createElement("option");
    option.value = category.value;
    option.textContent = category.label;
    categoryInput.appendChild(option);
  }
  categoryInput.value = DEFAULT_CATEGORY;
}

function updateEndedUseStyle() {
  formPanel.classList.toggle("ended-use", Boolean(endOfUseDateInput.value));
}

function formatMonthlyCost(value) {
  return `${formatCurrency(value)} /月`;
}

function parseCurrencyInputValue(value) {
  const normalizedValue = String(value ?? "").replaceAll(",", "").trim();
  const amount = Number(normalizedValue);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

function formCostItem() {
  return {
    purchaseDate: purchaseDateInput.value,
    purchasePrice: parseCurrencyInputValue(purchasePriceInput.value),
    yearsOfUse: Number(yearsOfUseInput.value),
    endOfUseDate: endOfUseDateInput.value,
    monthlyCostRounding: state.editingId ? state.monthlyCostRounding : "truncate-final",
    additionalCosts: collectAdditionalCosts(),
  };
}

const saleForm = createPcSaleForm({
  form,
  itemLabel: "商品",
  getItem: formCostItem,
  calculateSchedule: durableSaleSchedule,
  setEndOfUseDate: value => { endOfUseDateInput.value = value; updateEndedUseStyle(); },
  onChange: () => { state.isDirty = true; updateCalculationResult(); },
});

function updateCalculationResult() {
  const item = formCostItem();
  const schedule = durableCostSchedule(item);
  for (const row of additionalCostList.children) {
    const date = row.querySelector(".additional-cost-date").value;
    const duration = row.querySelector(".additional-cost-months");
    duration.parentElement.hidden = !additionalCostNeedsDuration(schedule, date);
    duration.required = !duration.parentElement.hidden;
  }
  const total = item.purchasePrice + calculateAdditionalCostTotal(item);
  const rawMonthly = item.yearsOfUse > 0 ? total / (item.yearsOfUse * 12) : 0;
  const dated = item.additionalCosts.some(cost => cost.expenseDate);
  const scheduledItem = {
    ...item,
    additionalCosts: item.additionalCosts.filter(cost => cost.expenseMonths || !additionalCostNeedsDuration(schedule, cost.expenseDate)),
  };
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const sale = saleForm.getSale();
  const sold = sale && durableSaleSchedule({ ...scheduledItem, sale });
  const costs = durableAdditionalCostSchedules(scheduledItem, schedule);
  const afterSale = sold && now >= sold.sold;
  const useEnded = saleDate(item.endOfUseDate);
  const excludeAfterUse = !sold?.sale.method && useEnded && now > useEnded && shouldExcludeUnderusedMonthlyCost();
  const activeAdditionalCost = !excludeAfterUse && costs.some(cost => cost.start <= now && now < cost.end);
  const completed = afterSale ? now >= sold.end : schedule && now >= schedule.end && !activeAdditionalCost;
  const showCurrentCost = (afterSale && sold.sale.method === "independent") || (!completed && (dated || afterSale));
  const monthly = showCurrentCost ? durableMonthlyCostAt({ ...scheduledItem, sale }, now) : schedule?.monthly;
  calculationTotal.textContent = formatCurrency(total);
  calculationMonthlyCost.textContent = formatMonthlyCost(monthly ?? rawMonthly);
  calculationMonthlyCompleted.hidden = state.pcManagementLinked || !completed;
  document.getElementById("calculation-monthly-label").textContent = showCurrentCost ? "現在の月額コスト" : "月額コスト";
  const adjustment = document.getElementById("calculation-adjustment");
  adjustment.parentElement.hidden = state.pcManagementLinked;
  const adjustmentTotal = costs.reduce((sum, cost) => sum + cost.adjustment, schedule?.adjustment ?? 0);
  adjustment.textContent = schedule ? formatCurrency(adjustmentTotal) : "—";
  document.getElementById("calculation-adjustment-note").textContent = sold && !sold.sale.method
    ? sold.expired ? "売却前の最終月に調整済み" : "売却後の残額に引継ぎ（重複加算なし）"
    : dated ? "本体・追加費用それぞれの最終月で調整"
    : schedule ? `${schedule.adjustment < 0 ? "最終月に差引" : "最終月に加算"}（最終月 ${formatMonthlyCost(schedule.finalMonthly)}）` : "最終月に調整";
  saleForm.refresh();
}

function createAdditionalCostRow(cost = {}) {
  const row = document.createElement("div");
  row.className = "additional-cost-row";
  row.dataset.id = cost.id || createId();
  if (cost.id && !cost.expenseDate) {
    row.dataset.legacyAmount = String(cost.amount);
    row.dataset.legacyMemo = cost.memo;
  }
  if (Number.isFinite(Number(cost.createdAt))) {
    row.dataset.createdAt = String(cost.createdAt);
  }

  const amountInput = document.createElement("input");
  amountInput.className = "additional-cost-amount";
  amountInput.type = "number";
  amountInput.inputMode = "numeric";
  amountInput.min = "0";
  amountInput.step = "1";
  amountInput.placeholder = "金額";
  amountInput.value = cost.amount ?? "";
  amountInput.setAttribute("aria-label", "追加費用の金額");

  const memoInput = document.createElement("input");
  memoInput.className = "additional-cost-memo";
  memoInput.type = "text";
  memoInput.autocomplete = "off";
  memoInput.placeholder = "メモ";
  memoInput.value = pcPartMemoDisplayText(cost.memo);
  memoInput.setAttribute("aria-label", "追加費用のメモ");
  if (decodePcPartMemo(cost.memo)) {
    row.dataset.encodedMemo = cost.memo;
    memoInput.readOnly = true;
    memoInput.title = "PC管理のパーツ情報です。編集はパソコン管理画面で行ってください。";
  }

  const deleteButton = document.createElement("button");
  deleteButton.className = "danger-button small-button additional-cost-delete";
  deleteButton.type = "button";
  deleteButton.textContent = "削除";

  const dateLabel = document.createElement("label");
  dateLabel.textContent = "支出日";
  const dateInput = document.createElement("input");
  dateInput.className = "additional-cost-date";
  dateInput.type = "date";
  dateInput.required = row.dataset.legacyAmount === undefined;
  const today = new Date();
  dateInput.value = cost.expenseDate ?? `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  dateLabel.appendChild(dateInput);

  const durationLabel = document.createElement("label");
  durationLabel.textContent = "追加費用の使用予定期間（月）";
  durationLabel.hidden = true;
  const durationInput = document.createElement("input");
  durationInput.className = "additional-cost-months";
  durationInput.type = "number";
  durationInput.inputMode = "numeric";
  durationInput.min = "1";
  durationInput.max = "1200";
  durationInput.step = "1";
  durationInput.placeholder = "2年なら24";
  durationInput.value = cost.expenseMonths ?? "";
  durationLabel.appendChild(durationInput);

  row.append(dateLabel, amountInput, memoInput, deleteButton, durationLabel);
  return row;
}

function sortAdditionalCostsForDisplay(costs) {
  return normalizeAdditionalCosts(costs)
    .map((cost, index) => ({ ...cost, index }))
    .sort((a, b) => {
      const aCreatedAt = Number(a.createdAt ?? 0);
      const bCreatedAt = Number(b.createdAt ?? 0);
      if (aCreatedAt || bCreatedAt) return bCreatedAt - aCreatedAt;
      return b.index - a.index;
    });
}

function renderAdditionalCosts(costs) {
  additionalCostList.innerHTML = "";
  for (const cost of sortAdditionalCostsForDisplay(costs)) {
    additionalCostList.appendChild(createAdditionalCostRow(cost));
  }
  if (additionalCostList.children.length === 0) {
    additionalCostList.appendChild(createAdditionalCostRow({ createdAt: Date.now() }));
  }
  updateCalculationResult();
}

function collectAdditionalCosts({ forSave = false } = {}) {
  const costs = [];
  const rows = additionalCostList.querySelectorAll(".additional-cost-row");
  for (const row of rows) {
    const amountInput = row.querySelector(".additional-cost-amount");
    const memoInput = row.querySelector(".additional-cost-memo");
    if (!(amountInput instanceof HTMLInputElement) || !(memoInput instanceof HTMLInputElement)) continue;

    const rawAmount = amountInput.value.trim();
    const memo = row.dataset.encodedMemo || memoInput.value.trim();
    const createdAt = Number(row.dataset.createdAt);
    if (!rawAmount && !memo) continue;
    const durationInput = row.querySelector(".additional-cost-months");

    costs.push({
      id: row.dataset.id || createId(),
      amount: rawAmount ? Number(rawAmount) : Number.NaN,
      memo,
      createdAt: Number.isFinite(createdAt) ? createdAt : null,
      expenseDate: row.querySelector(".additional-cost-date").value,
      expenseMonths: !forSave || !durationInput.parentElement.hidden ? Number(durationInput.value) || null : null,
    });
  }
  return costs;
}

function validateAdditionalCostDates(item) {
  const schedule = durableCostSchedule(item);
  for (const row of additionalCostList.children) {
    const amount = row.querySelector(".additional-cost-amount").value;
    const memo = row.dataset.encodedMemo || row.querySelector(".additional-cost-memo").value.trim();
    if (!amount && !memo) continue;
    const value = row.querySelector(".additional-cost-date").value;
    if (!value && amount === row.dataset.legacyAmount && memo === row.dataset.legacyMemo) continue;
    if (!saleDate(value)) return "追加費用の支出日を入力してください。";
    if (!schedule) return "追加費用の月割りに使う購入日・購入価格・使用予定年数を確認してください。";
    if (!Number.isSafeInteger(Number(amount))) return "追加費用の金額は整数で入力してください。";
    if (value < item.purchaseDate) return "追加費用の支出日は購入日以降にしてください。";
    if (item.sale && value > item.sale.date) return "追加費用の支出日は売却日以前にしてください。";
    if (additionalCostNeedsDuration(schedule, value)) {
      const months = Number(row.querySelector(".additional-cost-months").value);
      if (!Number.isInteger(months) || months < 1 || months > 1200) {
        return "使用予定期間後の追加費用には、1〜1200か月の使用予定期間を入力してください。";
      }
    }
  }
  return null;
}

function fillForm(item) {
  idInput.value = item.id;
  nameInput.value = item.name;
  if (decodePcManagementModel(item.model)) {
    modelInput.value = pcManagementModelDisplayText(item.model);
    modelInput.dataset.encodedModel = item.model;
    modelInput.readOnly = true;
    modelInput.title = "PC管理の内部データです。編集はパソコン管理画面で行ってください。";
  } else {
    modelInput.value = item.model;
    delete modelInput.dataset.encodedModel;
    modelInput.readOnly = false;
    modelInput.title = "";
  }
  categoryInput.value = normalizeCategory(item.category);
  state.assetReferenceItemId = item.assetReferenceItemId ?? "";
  state.assetReferenceItemCode = item.assetReferenceItemCode ?? "";
  purchaseDateInput.value = item.purchaseDate;
  purchasePriceInput.value = item.purchasePrice;
  yearsOfUseInput.value = item.yearsOfUse;
  endOfUseDateInput.value = item.endOfUseDate;
  memoInput.value = item.memo;
  resetMemoPreview();
  hideFromTimelineInput.checked = Boolean(item.hideFromTimeline);
  state.excludeFromSummary = Boolean(item.excludeFromSummary);
  state.pcManagementLinked = Boolean(item.pcManagementLinked);
  state.monthlyCostRounding = item.monthlyCostRounding ?? null;
  saleForm.setItem(state.pcManagementLinked ? null : item);
  updatePcReflectButton();
  updateEndedUseStyle();
  renderAdditionalCosts(item.additionalCosts);
}

populateCategorySelect();

toListButton.addEventListener("click", () => {
  sessionStorageRemoveItem(EDITING_ITEM_ID_KEY);
  window.location.href = LIST_URL;
});


addCostButton.addEventListener("click", () => {
  state.isDirty = true;
  const row = createAdditionalCostRow({ createdAt: Date.now() });
  additionalCostList.prepend(row);
  row.querySelector(".additional-cost-amount")?.focus();
  updateCalculationResult();
});

additionalCostList.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (!target.classList.contains("additional-cost-delete")) return;
  state.isDirty = true;
  target.closest(".additional-cost-row")?.remove();
  if (additionalCostList.children.length === 0) {
    additionalCostList.appendChild(createAdditionalCostRow({ createdAt: Date.now() }));
  }
  updateCalculationResult();
});

nameInput.addEventListener("input", updatePcReflectButton);
categoryInput.addEventListener("change", updatePcReflectButton);
form.addEventListener("input", updateCalculationResult);
form.addEventListener("change", updateCalculationResult);
form.addEventListener("input", () => {
  state.isDirty = true;
});
form.addEventListener("change", () => {
  state.isDirty = true;
});

endOfUseDateInput.addEventListener("input", () => {
  updateEndedUseStyle();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  formError.textContent = "";
  const usePcManagement = event.submitter === pcReflectButton;
  const useFormData = event.submitter === useFormDataButton;

  const saleError = saleForm.validationError();
  if (saleError) { formError.textContent = saleError; return; }
  if (usePcManagement && saleForm.getSale()) {
    formError.textContent = "PC管理を反映する前に、売却記録を削除して更新してください。";
    return;
  }
  const item = {
    id: idInput.value || createId(),
    isUpdate: Boolean(state.editingId),
    name: nameInput.value.trim(),
    model: modelInput.dataset.encodedModel || modelInput.value.trim(),
    category: categoryInput.value,
    assetReferenceItemId: state.assetReferenceItemId,
    assetReferenceItemCode: state.assetReferenceItemCode,
    purchaseDate: purchaseDateInput.value,
    purchasePrice: Number(purchasePriceInput.value),
    yearsOfUse: Number(yearsOfUseInput.value),
    endOfUseDate: endOfUseDateInput.value,
    sale: saleForm.getSale(),
    monthlyCostRounding: formCostItem().monthlyCostRounding,
    memo: memoInput.value.trim(),
    hideFromTimeline: hideFromTimelineInput.checked,
    excludeFromSummary: state.excludeFromSummary,
    pcManagementLinked: usePcManagement || (!useFormData && state.pcManagementLinked),
    additionalCosts: collectAdditionalCosts({ forSave: true }),
  };
  const validation = validateItem(item) || validateAdditionalCostDates(item);
  if (validation) {
    formError.textContent = validation;
    return;
  }
  try {
    state.isBusy = true;
    submitButton.disabled = true;
    await saveItem(state.uid, item);
    if (shouldShowHiddenTimelineNotice(item)) {
      await showHiddenTimelineNoticeDialog();
    }
    sessionStorageRemoveItem(EDITING_ITEM_ID_KEY);
    state.isDirty = false;
    window.location.href = LIST_URL;
  } catch (error) {
    formError.textContent = firebaseErrorMessage(error, "保存に失敗しました。");
  } finally {
    state.isBusy = false;
    submitButton.disabled = false;
  }
});

async function initializeForm(user) {
  if (isLocalMode()) {
    state.uid = "local";
  } else if (!user) {
    window.location.href = "login.html";
    return;
  } else {
    state.uid = user.uid;
  }

  if (!state.editingId) {
    hideFromTimelineInput.checked = FROM_HIDDEN;
    state.pcManagementLinked = false;
    updatePcReflectButton();
    sessionStorageRemoveItem(EDITING_ITEM_ID_KEY);
    submitButton.textContent = "登録する";
    updateEndedUseStyle();
    renderAdditionalCosts([]);
    state.isDirty = false;
    return;
  }

  submitButton.textContent = "更新する";

  sessionStorageSetItem(EDITING_ITEM_ID_KEY, state.editingId);
  try {
    const item = await loadItem(state.uid, state.editingId);
    if (!item) {
      sessionStorageRemoveItem(EDITING_ITEM_ID_KEY);
      authError.textContent = "編集対象が見つかりません。";
      return;
    }
    fillForm(item);
    state.isDirty = false;
  } catch (error) {
    authError.textContent = firebaseErrorMessage(error, "データ取得に失敗しました。");
  }
}

if (isLocalMode()) {
  initializeForm(null);
} else {
  onAuthChanged(initializeForm);
}

registerServiceWorker();
