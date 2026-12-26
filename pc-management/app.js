import { createExpandableText, enhanceExpandableTextarea } from "../js/services/expandable-text.js?v=168";
import { createTimelineDayControls, shiftTimelineDay } from "../js/services/timeline-day-controls.js?v=158";
import { normalizePcSale, pcCostSchedule, pcCostMonthlyCostAt, pcSaleSchedule, pcSaleMonthlyCostAt, dateFromMonthPosition, pcItemBeforeSale } from "../js/services/pc-sale.js?v=164";
import { createPcSaleForm } from "./sale-form.js?v=165";
import { pcPurchaseIntervals } from "../js/services/pc-summary.js?v=164";
import { markPurchaseEnd } from "../js/services/timeline-purchase-end.js?v=171";
import { mountPurchaseGraph } from "../js/services/timeline-purchase-graph.js?v=161";
import { createTimelineGraphViewport } from "../js/services/timeline-graph-viewport.js?v=160";
import { HOLIDAY_UPDATE_KEY } from "../js/services/holiday-update.js?v=157";
import { createTimelineMarkerTooltip } from "../js/services/timeline-marker-tooltip.js?v=154";
import {
  firebaseErrorMessage,
} from "../js/common.js";
import { isLocalMode } from "../js/platform/local-db.js";
import { onAuthChanged, registerServiceWorker } from "../js/services/auth.js";
import { shouldExcludeUnderusedMonthlyCost } from "../js/services/app-settings.js";
import { accountingSummaryReference, accountingSummaryLabel, snapToDayPosition } from "../js/services/monthly-summary.js?v=158";
import {
  deleteItem as deletePcItem,
  getItems as getPcItems,
  saveItem as savePcItem,
} from "../js/storage/pc-items/index.js";

const PC_ITEMS_COLLECTION = "durableGoodsItems";
const SOURCE_TYPE = "pcManagement";
const DATA_VERSION = 7;
const SCHEMA_TYPE = "pcPartLifecycle";
const HIDDEN_TIMELINE_NOTICE_MESSAGE = "非表示でも使用年数が未達の場合は加算されます。";
const TIMELINE_MIN_YEAR = 2015;
const TIMELINE_MAX_YEAR = 2055;
const DESKTOP_YEAR_WIDTH = 168;
const DESKTOP_LABEL_WIDTH = 230;
const MOBILE_YEAR_WIDTH = 28;
const MOBILE_LABEL_WIDTH = 72;
const TIMELINE_MODE = document.body.dataset.timelineMode || "visible";
const FROM_HIDDEN = new URLSearchParams(window.location.search).get("from") === "hidden";
const LIST_URL = FROM_HIDDEN ? "hidden.html" : "index.html";
const SUMMARY_TOGGLE_LONG_PRESS_MS = 600;
const SUMMARY_TOGGLE_MOVE_CANCEL_PX = 10;
const TIMELINE_MARKER_LONG_PRESS_MS = 500;
const TIMELINE_MARKER_AUTO_SCROLL_EDGE_PX = 48;
const TIMELINE_MARKER_AUTO_SCROLL_MAX_PX = 18;
const TIMELINE_MARKER_VERTICAL_AUTO_SCROLL_EDGE_PX = 72;
const TIMELINE_MARKER_VERTICAL_AUTO_SCROLL_MAX_PX = 16;
const TIMELINE_MOUSE_PAN_START_PX = 4;
const PC_FILTER_LONG_PRESS_MS = 600;
const PC_FILTER_MOVE_CANCEL_PX = 10;

const pcNameLabels = {
  main: "メインPC",
  sub: "サブPC",
};

const pcNameOptions = Object.entries(pcNameLabels).map(([value, label]) => ({ value, label }));

const elements = {
  summaryCount: document.getElementById("summary-count"),
  summaryTotal: document.getElementById("summary-total"),
  summaryMonthly: document.getElementById("summary-monthly"),
  purchaseGraphButton: document.getElementById("purchase-graph-button"),
  authError: document.getElementById("auth-error"),
  createButton: document.getElementById("create-button"),
  timelineMarkerDate: document.getElementById("timeline-marker-date"),
  categoryFilter: document.getElementById("category-filter"),
  hiddenButton: document.getElementById("hidden-button"),
  settingsButton: document.getElementById("settings-button"),
  backButton: document.getElementById("back-button"),
  helpButton: document.getElementById("help-button"),
  helpDialog: document.getElementById("help-dialog"),
  helpCloseButton: document.getElementById("help-close-button"),
  toListButton: document.getElementById("to-list-button"),
  formPanel: document.getElementById("form-panel"),
  form: document.getElementById("pc-form"),
  formError: document.getElementById("form-error"),
  resetButton: document.getElementById("reset-button"),
  submitButton: document.getElementById("submit-button"),
  itemList: document.getElementById("item-list"),
  calculationTotal: document.getElementById("calculation-total"),
  calculationMonthlyCost: document.getElementById("calculation-monthly-cost"),
  calculationAdjustment: document.getElementById("calculation-adjustment"),
  calculationAdjustmentNote: document.getElementById("calculation-adjustment-note"),
  id: document.getElementById("pc-id"),
  partName: document.getElementById("part-name"),
  modelNumber: document.getElementById("model-number"),
  pcName: document.getElementById("pc-name"),
  specDetail: document.getElementById("spec-detail"),
  purchaseDate: document.getElementById("purchase-date"),
  purchasePrice: document.getElementById("purchase-price"),
  yearsOfUse: document.getElementById("years-of-use"),
  endOfUseDate: document.getElementById("end-of-use-date"),
  memo: document.getElementById("memo"),
  hideFromTimeline: document.getElementById("hide-from-timeline"),
  itemDialog: document.getElementById("item-dialog"),
  dialogItemName: document.getElementById("dialog-item-name"),
  dialogItemMeta: document.getElementById("dialog-item-meta"),
  dialogEditButton: document.getElementById("dialog-edit-button"),
  dialogDeleteButton: document.getElementById("dialog-delete-button"),
  dialogCloseButton: document.getElementById("dialog-close-button"),
  specListTitle: document.getElementById("spec-list-title"),
  specListContent: document.getElementById("spec-list-content"),
  specSaveButton: document.getElementById("spec-save-button"),
};

const state = {
  uid: null,
  items: [],
  summaryItemIds: new Set(),
  selectedPcNames: new Set(pcNameOptions.map((option) => option.value)),
  selectedItemId: null,
  editingId: new URLSearchParams(window.location.search).get("id"),
  resizeTimer: null,
  isDirty: false,
  isBusy: false,
  summaryToggleLongPress: null,
  timelineMarkerMonth: initialTimelineMarkerMonth(),
  timelineMarkerDrag: null,
  pcFilterLongPress: null,
  ignoreNextCategoryClick: false,
  showPurchaseGraph: false,
};

let purchaseGraph = null;
let graphViewport = null;
let saleForm = null;
const resetSpecPreview = elements.specDetail && enhanceExpandableTextarea(elements.specDetail);
const resetMemoPreview = elements.memo && enhanceExpandableTextarea(elements.memo);
window.addEventListener("storage", (event) => {
  if (event.key === HOLIDAY_UPDATE_KEY || event.key === null) updateTimelineMarkerDate();
});
const markerDateTooltip = createTimelineMarkerTooltip(elements.itemList, timelineMarkerMonth, () => Boolean(state.timelineMarkerDrag?.isDragging));
const markerDayControls = createTimelineDayControls(elements.itemList, moveTimelineMarkerByDay, markerDateTooltip);

function createId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

function createElement(tagName, className, textContent = "") {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  if (textContent) element.textContent = textContent;
  return element;
}

function formatCurrency(value) {
  return new Intl.NumberFormat("ja-JP", {
    style: "currency",
    currency: "JPY",
    maximumFractionDigits: 0,
  }).format(Number(value) || 0);
}

function parseCurrencyInputValue(value) {
  const normalizedValue = String(value ?? "").replaceAll(",", "").trim();
  const amount = Number(normalizedValue);
  return Number.isFinite(amount) && amount >= 0 ? amount : Number.NaN;
}

function toMillis(value, fallback = Date.now()) {
  const timestampSeconds = Number(value?.seconds);
  if (Number.isFinite(timestampSeconds)) {
    const timestampNanoseconds = Number(value?.nanoseconds ?? 0);
    return (timestampSeconds * 1000) + Math.floor(timestampNanoseconds / 1000000);
  }

  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : fallback;
}

function parseDate(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;

  const match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (match) {
    const [, year, month, day] = match;
    const date = new Date(Number(year), Number(month) - 1, Number(day));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const date = new Date(`${text}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toMonthIndex(date) {
  return date.getFullYear() * 12 + date.getMonth();
}

function daysInMonth(date) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

function toMonthPosition(date) {
  return toMonthIndex(date) + (date.getDate() - 1) / daysInMonth(date);
}

function addYearsClamped(date, years) {
  const targetYear = date.getFullYear() + years;
  const targetMonth = date.getMonth();
  const targetDay = Math.min(date.getDate(), new Date(targetYear, targetMonth + 1, 0).getDate());
  return new Date(targetYear, targetMonth, targetDay);
}

function formatYearMonthFromIndex(monthIndex) {
  const normalizedMonthIndex = Math.floor(monthIndex);
  const year = Math.floor(normalizedMonthIndex / 12);
  const month = (normalizedMonthIndex % 12) + 1;
  return `${year}/${String(month).padStart(2, "0")}`;
}

function formatMonthlyCost(value) {
  return `${formatCurrency(value)} /月`;
}

function formatTextValue(value) {
  return String(value ?? "").trim() || "未入力";
}

function fileTimestamp() {
  const now = new Date();
  const parts = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
  ];
  return `${parts[0]}${parts[1]}${parts[2]}-${parts[3]}${parts[4]}`;
}

function calculateMonthlyCost(item) {
  const purchasePrice = Number(item.purchasePrice ?? 0);
  const yearsOfUse = Number(item.yearsOfUse ?? 0);
  if (!Number.isFinite(purchasePrice) || !Number.isFinite(yearsOfUse) || yearsOfUse <= 0) return 0;
  const monthly = purchasePrice / (yearsOfUse * 12);
  return item.monthlyCostRounding === "truncate-final" ? Math.trunc(monthly) : monthly;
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

function monthlyCostAt(item, monthPosition = currentMonthIndex()) {
  if (item.sale) {
    const saleCost = pcSaleMonthlyCostAt(item, dateFromMonthPosition(monthPosition));
    if (saleCost !== null) return saleCost;
  }
  if (!parseDate(item.purchaseDate)) {
    return calculateMonthlyCost(item);
  }
  const adjustedCost = pcCostMonthlyCostAt(item, dateFromMonthPosition(monthPosition));
  if (adjustedCost !== null) return adjustedCost;
  if (isPastPlannedEnd(item, monthPosition)) {
    return 0;
  }
  return calculateMonthlyCost(item);
}

function summaryMonthlyCost(item, monthPosition = timelineMarkerMonth()) {
  return monthlyCostAt(item, monthPosition);
}


function timelineMarkerMonth() {
  const position = Number.isFinite(state.timelineMarkerMonth) ? state.timelineMarkerMonth : currentMonthIndex();
  return snapToDayPosition(position);
}

function updateTimelineMarkerDate() {
  if (!elements.timelineMarkerDate) return;
  const reference = accountingSummaryReference(timelineMarkerMonth());
  const summary = calculateSummaryAt(reference.position);
  elements.timelineMarkerDate.dataset.summaryMode = "monthly";
  elements.timelineMarkerDate.textContent = accountingSummaryLabel(timelineMarkerMonth(), formatCurrency(summary.monthlyCost));
}

function activeEndMonth(item) {
  if (item.sale) {
    const schedule = pcSaleSchedule(item);
    if (schedule) return toMonthPosition(schedule.end);
  }
  if (isUnderusedEndedItem(item) && !shouldExcludeUnderusedMonthlyCost()) {
    return itemPlannedEndMonth(item);
  }
  if (item.endOfUseDate) return itemActualEndMonth(item);
  return Math.max(itemPlannedEndMonth(item), currentMonthIndex());
}

function isActiveAtTimelineMarker(item, monthPosition = timelineMarkerMonth()) {
  return itemStartMonth(item) <= monthPosition && monthPosition <= activeEndMonth(item);
}

function summaryActiveEndMonth(item) {
  if (item.sale) {
    const schedule = pcSaleSchedule(item);
    if (schedule) return toMonthPosition(schedule.end);
  }
  const cost = item.monthlyCostRounding === "truncate-final" && pcCostSchedule(item);
  const lastDay = cost && new Date(cost.end.getFullYear(), cost.end.getMonth(), cost.end.getDate() - 1);
  const plannedEnd = cost ? toMonthPosition(lastDay) : itemPlannedEndMonth(item);
  if (!item.endOfUseDate) return plannedEnd;
  const actualEnd = itemActualEndMonth(item);
  return actualEnd < plannedEnd && !shouldExcludeUnderusedMonthlyCost()
    ? plannedEnd
    : Math.min(actualEnd, plannedEnd);
}

function isActiveInSummaryAtTimelineMarker(item, monthPosition = timelineMarkerMonth()) {
  if (item.sale) {
    const schedule = pcSaleSchedule(item);
    if (schedule) return monthPosition < toMonthPosition(schedule.sold)
      ? isActiveInSummaryAtTimelineMarker(pcItemBeforeSale(item), monthPosition)
      : monthPosition < toMonthPosition(schedule.end);
  }
  return itemStartMonth(item) <= monthPosition && monthPosition <= summaryActiveEndMonth(item);
}

function isPastPlannedEnd(item, monthPosition = timelineMarkerMonth()) {
  return itemPlannedEndMonth(item) < monthPosition;
}

function isMonthlyCostExcluded(item) {
  if (item.sale) {
    const schedule = pcSaleSchedule(item);
    if (schedule) return currentMonthIndex() >= toMonthPosition(schedule.end);
  }
  return isActualUseEnded(item) && itemPlannedEndMonth(item) <= currentMonthIndex();
}

function isActualUseEnded(item) {
  return Boolean(item.endOfUseDate) && itemActualEndMonth(item) <= currentMonthIndex();
}

function isUnderusedEndedItem(item) {
  return (
    isActualUseEnded(item) &&
    itemActualEndMonth(item) < itemPlannedEndMonth(item) &&
    currentMonthIndex() < itemPlannedEndMonth(item)
  );
}

function isMonthlyCostSummaryExcluded(item) {
  if (item.sale && pcSaleSchedule(item)) return isMonthlyCostExcluded(item);
  if (isMonthlyCostExcluded(item)) {
    return true;
  }
  if (isUnderusedEndedItem(item)) {
    return shouldExcludeUnderusedMonthlyCost();
  }
  return false;
}

function isSummaryExcluded(item) {
  return Boolean(item.excludeFromSummary);
}

function timelineLabelClass(item) {
  const classes = ["timeline-row-label"];
  if (state.summaryItemIds.has(item.id)) classes.push("summary-included");
  if (isMonthlyCostSummaryExcluded(item)) classes.push("monthly-cost-excluded");
  if (isSummaryExcluded(item)) classes.push("summary-excluded");
  return classes.join(" ");
}

function normalizePcName(value) {
  return pcNameLabels[value] ? value : "main";
}

function normalizePcPartItem(value) {
  const item = value && typeof value === "object" ? value : {};
  const purchasePrice = Number(item.purchasePrice ?? item.price ?? 0);
  const normalized = {
    id: item.id || createId(),
    sourceType: SOURCE_TYPE,
    partName: String(item.partName ?? item.name ?? item.itemName ?? ""),
    modelNumber: String(item.modelNumber ?? item.model ?? ""),
    pcName: normalizePcName(item.pcName),
    specDetail: String(item.specDetail ?? ""),
    purchaseDate: String(item.purchaseDate ?? ""),
    purchasePrice: Number.isFinite(purchasePrice) ? purchasePrice : 0,
    yearsOfUse: Number(item.yearsOfUse ?? 5),
    endOfUseDate: String(item.endOfUseDate ?? ""),
    sale: normalizePcSale(item.sale),
    monthlyCostRounding: item.monthlyCostRounding === "truncate-final" ? "truncate-final" : null,
    memo: String(item.memo ?? ""),
    hideFromTimeline: Boolean(item.hideFromTimeline),
    excludeFromSummary: Boolean(item.excludeFromSummary),
    createdAt: toMillis(item.createdAt),
    updatedAt: toMillis(item.updatedAt),
  };
  return {
    ...normalized,
    monthlyCost: calculateMonthlyCost(normalized),
  };
}

function toFirestorePayload(item) {
  const normalized = normalizePcPartItem(item);
  return {
    id: normalized.id,
    dataVersion: DATA_VERSION,
    schemaType: SCHEMA_TYPE,
    sourceType: SOURCE_TYPE,
    category: "pc",
    name: normalized.partName,
    itemName: normalized.partName,
    partName: normalized.partName,
    model: normalized.modelNumber,
    modelNumber: normalized.modelNumber,
    pcName: normalized.pcName,
    specDetail: normalized.specDetail,
    purchaseDate: normalized.purchaseDate,
    price: normalized.purchasePrice,
    purchasePrice: normalized.purchasePrice,
    yearsOfUse: normalized.yearsOfUse,
    endOfUseDate: normalized.endOfUseDate,
    sale: normalized.sale,
    monthlyCostRounding: normalized.monthlyCostRounding,
    memo: normalized.memo,
    hideFromTimeline: normalized.hideFromTimeline,
    excludeFromSummary: normalized.excludeFromSummary,
    monthlyCost: calculateMonthlyCost(normalized),
    additionalCosts: [],
    createdAt: normalized.createdAt,
    updatedAt: normalized.updatedAt,
  };
}

async function loadFirestoreItems(uid) {
  return sortItems((await getPcItems(uid)).map(normalizePcPartItem));
}

async function saveFirestoreItem(uid, item) {
  const normalized = normalizePcPartItem(item);
  await savePcItem(uid, toFirestorePayload(normalized));
}

async function removeFirestoreItem(uid, itemId) {
  await deletePcItem(uid, itemId);
}

async function loadStorageItems(uid) {
  return loadFirestoreItems(uid);
}

async function saveStorageItem(uid, item) {
  const normalized = normalizePcPartItem(item);
  const existing = state.items.find((currentItem) => currentItem.id === normalized.id);
  await saveFirestoreItem(uid, {
    ...existing,
    ...normalized,
    createdAt: existing?.createdAt ?? normalized.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  });
}

async function removeStorageItem(uid, itemId) {
  await removeFirestoreItem(uid, itemId);
}

function sortItems(items) {
  return [...items].sort((a, b) => {
    const pcCompare = String(a.pcName).localeCompare(String(b.pcName));
    if (pcCompare !== 0) return pcCompare;
    const dateCompare = String(b.purchaseDate).localeCompare(String(a.purchaseDate));
    if (dateCompare !== 0) return dateCompare;
    return String(a.partName).localeCompare(String(b.partName), "ja");
  });
}

function visibleItems() {
  return state.items.filter((item) =>
    (TIMELINE_MODE === "hidden" ? item.hideFromTimeline : !item.hideFromTimeline) &&
    state.selectedPcNames.has(item.pcName)
  );
}

function summaryItems() {
  return state.items.filter((item) => state.selectedPcNames.has(item.pcName));
}

function syncSelectedItem(items) {
  if (!items.some((item) => item.id === state.selectedItemId)) {
    state.selectedItemId = items[0]?.id ?? null;
  }
}

function itemStartMonth(item) {
  const purchaseDate = parseDate(item.purchaseDate);
  return purchaseDate ? toMonthPosition(purchaseDate) : TIMELINE_MIN_YEAR * 12;
}

function initialTimelineMarkerMonth() {
  if (!document.getElementById("spec-list-content")) return currentMonthIndex();
  const value = new URLSearchParams(window.location.search).get("summaryMonth");
  const position = value === null || value.trim() === "" ? NaN : Number(value);
  return Number.isFinite(position) && position >= 12 && position < 9999 * 12
    ? position
    : currentMonthIndex();
}

function currentMonthIndex() {
  return toMonthPosition(new Date());
}

function itemPlannedEndMonth(item) {
  const purchaseDate = parseDate(item.purchaseDate);
  const yearsOfUse = Math.max(Number(item.yearsOfUse) || 1, 1);
  if (!purchaseDate) return itemStartMonth(item) + yearsOfUse * 12;
  return toMonthPosition(addYearsClamped(purchaseDate, yearsOfUse));
}

function itemActualEndMonth(item) {
  const endOfUseDate = parseDate(item.endOfUseDate);
  if (endOfUseDate) return Math.max(itemStartMonth(item), toMonthPosition(endOfUseDate));
  return currentMonthIndex();
}

function itemEndMonth(item) {
  if (item.endOfUseDate) return itemActualEndMonth(item);
  return Math.max(itemPlannedEndMonth(item), itemActualEndMonth(item));
}

function itemUnusedPeriodEndMonth(item) {
  if (item.sale) {
    const schedule = pcSaleSchedule(item);
    if (schedule) return toMonthPosition(schedule.end);
  }
  if (!item.endOfUseDate) return itemEndMonth(item);
  return itemPlannedEndMonth(item);
}

function itemTimelineEndMonth(item) {
  if (item.endOfUseDate) return Math.max(itemEndMonth(item), itemUnusedPeriodEndMonth(item));
  return itemEndMonth(item);
}

function itemEndLabel(item, endMonth) {
  if (item.endOfUseDate) return `${formatYearMonthFromIndex(endMonth)} (使用終了)`;
  return `${formatYearMonthFromIndex(endMonth)} (${item.yearsOfUse}年)`;
}

function calculateLifecycleProgress(item) {
  const startMonth = itemStartMonth(item);
  const durationMonths = Math.max(itemPlannedEndMonth(item) - startMonth, 1);
  return (currentMonthIndex() - startMonth) / durationMonths;
}

function lifecycleStatus(item) {
  if (item.endOfUseDate) return "ended";
  const progress = calculateLifecycleProgress(item);
  if (progress >= 1) return "ended";
  if (progress >= 0.85) return "danger";
  if (progress >= 0.5) return "warning";
  return "normal";
}

function pcNameClass(item) {
  return item.pcName === "sub" ? "category-pc-sub" : "category-pc-main";
}

function pcNameClassFromValue(value) {
  return value === "sub" ? "category-pc-sub" : "category-pc-main";
}

function timelineLayout() {
  const isCompact = window.matchMedia("(max-width: 640px)").matches;
  return {
    isCompact,
    labelWidth: isCompact ? MOBILE_LABEL_WIDTH : DESKTOP_LABEL_WIDTH,
    yearWidth: isCompact ? MOBILE_YEAR_WIDTH : DESKTOP_YEAR_WIDTH,
  };
}

function resolveTimelineRange(items) {
  let minYear = TIMELINE_MIN_YEAR;
  let maxYear = TIMELINE_MAX_YEAR;
  for (const item of items) {
    minYear = Math.min(minYear, Math.floor(itemStartMonth(item) / 12));
    maxYear = Math.max(maxYear, Math.ceil(itemTimelineEndMonth(item) / 12));
  }
  return { minYear, maxYear };
}

function currentLinePosition(minYear, maxYear) {
  const { labelWidth, yearWidth } = timelineLayout();
  const minMonth = minYear * 12;
  const maxMonth = maxYear * 12;
  const markerMonth = timelineMarkerMonth();

  if (markerMonth < minMonth || markerMonth > maxMonth) return null;
  return labelWidth + ((markerMonth - minMonth) / 12) * yearWidth;
}

function renderAxis(grid, minYear, maxYear, positionClass) {
  const { isCompact, labelWidth, yearWidth } = timelineLayout();
  const axis = createElement("div", `timeline-axis ${positionClass}`);
  const yearCount = maxYear - minYear;

  for (let year = minYear; year <= maxYear; year += 1) {
    if (isCompact && year % 5 !== 0) continue;
    const marker = createElement("span", "timeline-year", String(year));
    marker.style.left = `${labelWidth + (year - minYear) * yearWidth}px`;
    axis.appendChild(marker);
  }

  for (let index = 0; index <= yearCount * 12; index += 1) {
    const tick = createElement("span", index % 12 === 0 ? "timeline-tick major" : "timeline-tick");
    tick.style.left = `${labelWidth + (index / 12) * yearWidth}px`;
    axis.appendChild(tick);
  }

  grid.appendChild(axis);
}

function renderCurrentLine(grid, minYear, maxYear) {
  const currentPosition = currentLinePosition(minYear, maxYear);
  const currentLabelPosition = actualCurrentLinePosition(minYear, maxYear);

  if (currentPosition !== null) {
    const currentLine = createElement("div", "timeline-current-line");
    currentLine.style.left = `${currentPosition}px`;
    grid.appendChild(currentLine);

    const currentHandle = createElement("button", "timeline-current-handle", "✋");
    currentHandle.type = "button";
    currentHandle.dataset.action = "drag-current-line";
    currentHandle.setAttribute("aria-label", "集計する日付を動かす");
    currentHandle.title = "ダブルクリックで今日に戻す";
    currentHandle.style.left = `${currentPosition}px`;
    grid.appendChild(currentHandle);

    const bottomHandle = currentHandle.cloneNode(true);
    bottomHandle.classList.add("bottom");
    grid.appendChild(bottomHandle);
  }

  if (currentLabelPosition !== null) {
    const currentLabel = createElement("div", "timeline-current-label", "今日");
    currentLabel.style.left = `${currentLabelPosition}px`;
    grid.appendChild(currentLabel);
  }
}

function renderTimelineIntervalHandles(grid) {
  const handleTemplate = grid.querySelector(".timeline-current-handle:not(.bottom)");
  if (!(handleTemplate instanceof HTMLButtonElement)) return;

  const rows = [...grid.querySelectorAll(".timeline-row")];
  for (let itemNumber = 9; itemNumber < rows.length; itemNumber += 9) {
    const row = rows[itemNumber - 1];
    const handle = handleTemplate.cloneNode(true);
    handle.classList.add("interval");
    handle.style.top = `${row.offsetTop + row.offsetHeight / 2}px`;
    grid.appendChild(handle);
  }
}

function actualCurrentLinePosition(minYear, maxYear) {
  const { labelWidth, yearWidth } = timelineLayout();
  const minMonth = minYear * 12;
  const maxMonth = maxYear * 12;
  const nowPosition = currentMonthIndex();
  if (nowPosition < minMonth || nowPosition > maxMonth) return null;
  return labelWidth + ((nowPosition - minMonth) / 12) * yearWidth;
}

function centerCurrentLine(scroll, minYear, maxYear) {
  const currentPosition = currentLinePosition(minYear, maxYear);
  if (currentPosition === null) return;
  const { labelWidth } = timelineLayout();
  requestAnimationFrame(() => {
    const maxScrollLeft = Math.max(scroll.scrollWidth - scroll.clientWidth, 0);
    const visibleTimelineWidth = Math.max(scroll.clientWidth - labelWidth, 1);
    const targetScrollLeft = currentPosition - labelWidth - visibleTimelineWidth / 2;
    scroll.scrollLeft = Math.min(Math.max(targetScrollLeft, 0), maxScrollLeft);
  });
}

function isTimelineMousePanTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  return !target.closest(".timeline-row-label, [data-action='drag-current-line'], [data-action='step-day']");
}

function enableTimelineMousePanning(scroll) {
  let pan = null;
  let suppressNextClick = false;

  const finishPan = (event) => {
    if (!pan || pan.pointerId !== event.pointerId) return;
    const completedPan = pan;
    pan = null;
    if (scroll.hasPointerCapture?.(completedPan.pointerId)) {
      scroll.releasePointerCapture(completedPan.pointerId);
    }
    scroll.classList.remove("mouse-panning");
    if (completedPan.isPanning) {
      suppressNextClick = true;
      window.setTimeout(() => {
        suppressNextClick = false;
      }, 0);
    }
  };

  scroll.addEventListener(
    "click",
    (event) => {
      if (!suppressNextClick) return;
      suppressNextClick = false;
      event.preventDefault();
      event.stopPropagation();
    },
    true
  );

  scroll.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    const panVertically = !scroll.classList.contains("timeline-graph-header-scroll");
    if (!isTimelineMousePanTarget(event.target) || (!panVertically && scroll.scrollWidth <= scroll.clientWidth)) return;

    pan = {
      pointerId: event.pointerId,
      startX: event.clientX,
      lastY: event.clientY,
      panVertically,
      startScrollLeft: scroll.scrollLeft,
      isPanning: false,
    };
  });

  scroll.addEventListener("pointermove", (event) => {
    if (!pan || pan.pointerId !== event.pointerId) return;
    if ((event.buttons & 1) === 0) {
      finishPan(event);
      return;
    }
    const distance = event.clientX - pan.startX;
    const verticalDistance = pan.lastY - event.clientY;

    if (!pan.isPanning) {
      if (Math.max(Math.abs(distance), pan.panVertically ? Math.abs(verticalDistance) : 0) < TIMELINE_MOUSE_PAN_START_PX) return;
      pan.isPanning = true;
      scroll.classList.add("mouse-panning");
      scroll.focus({ preventScroll: true });
      scroll.setPointerCapture?.(event.pointerId);
    }

    event.preventDefault();
    scroll.scrollLeft = pan.startScrollLeft - distance;
    if (pan.panVertically && verticalDistance) window.scrollBy(0, verticalDistance);
    pan.lastY = event.clientY;
  });

  scroll.addEventListener("pointerup", finishPan);
  scroll.addEventListener("pointercancel", finishPan);
  scroll.addEventListener("lostpointercapture", finishPan);
  scroll.addEventListener("pointerleave", (event) => {
    if (pan && !pan.isPanning) finishPan(event);
  });
}

function renderEmptyTimeline() {
  if (!elements.itemList) return;
  elements.itemList.innerHTML = "";
  const empty = createElement("div", "timeline-empty");
  const message =
    TIMELINE_MODE === "hidden"
      ? "帯を表示しないパーツはありません。"
      : "パーツを登録すると、購入日から使用年数までのライフサイクル帯を表示します。";
  empty.innerHTML = `
    <strong>登録データがありません</strong>
    <span></span>
  `;
  empty.querySelector("span").textContent = message;
  elements.itemList.appendChild(empty);
}

function renderLoadingTimeline() {
  if (!elements.itemList) return;
  elements.itemList.innerHTML = "";
  const loading = createElement("div", "timeline-empty timeline-loading");
  loading.innerHTML = `
    <strong>読込中です</strong>
    <span>データを準備しています。</span>
  `;
  elements.itemList.appendChild(loading);
}

function renderTimeline() {
  if (!elements.itemList) return;
  graphViewport?.destroy();
  graphViewport = null;
  purchaseGraph = null;
  const items = sortItems(visibleItems());
  if (elements.purchaseGraphButton) elements.purchaseGraphButton.disabled = items.length === 0;
  elements.itemList.innerHTML = "";
  if (items.length === 0) {
    renderEmptyTimeline();
    return;
  }

  const { minYear, maxYear } = resolveTimelineRange(items);
  const { labelWidth, yearWidth, isCompact } = timelineLayout();
  const timelineWidth = labelWidth + (maxYear - minYear) * yearWidth;
  const minMonth = minYear * 12;

  const scroll = createElement("div", "timeline-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("aria-label", "ライフサイクル年表。横にスクロールできます。");
  enableTimelineMousePanning(scroll);

  const grid = createElement("div", "timeline-grid");
  grid.dataset.minYear = String(minYear);
  grid.dataset.maxYear = String(maxYear);
  grid.style.width = `${timelineWidth}px`;
  grid.style.setProperty("--label-width", `${labelWidth}px`);
  grid.style.setProperty("--year-width", `${yearWidth}px`);

  renderAxis(grid, minYear, maxYear, "timeline-axis-top");
  renderCurrentLine(grid, minYear, maxYear);

  purchaseGraph = mountPurchaseGraph(grid, {
    intervals: pcPurchaseIntervals(summaryItems()),
    minYear, maxYear, labelWidth, yearWidth, compact: isCompact, visible: state.showPurchaseGraph,
  });
  purchaseGraph.update(timelineMarkerMonth(), calculateSummaryAt(timelineMarkerMonth()).purchaseTotal);

  const rows = createElement("div", "timeline-rows");
  for (const item of items) {
    const startMonth = itemStartMonth(item);
    const endMonth = itemEndMonth(item);
    const unusedPeriodEndMonth = itemUnusedPeriodEndMonth(item);
    const plannedEndMonth = itemPlannedEndMonth(item);
    const status = lifecycleStatus(item);
    const left = labelWidth + ((startMonth - minMonth) / 12) * yearWidth;
    const width = Math.max(((endMonth - startMonth) / 12) * yearWidth, timelineLayout().isCompact ? 32 : 84);
    const unusedPeriodLeft = labelWidth + ((endMonth - minMonth) / 12) * yearWidth;
    const unusedPeriodWidth = ((unusedPeriodEndMonth - endMonth) / 12) * yearWidth;
    const overuseStartPercent = ((plannedEndMonth - startMonth) / Math.max(endMonth - startMonth, 1)) * 100;
    const isOverused = itemActualEndMonth(item) > plannedEndMonth;
    const isSelected = item.id === state.selectedItemId;
    const colorClass = pcNameClass(item);

    const row = createElement("div", "timeline-row");
    const label = createElement(
      "div",
      timelineLabelClass(item)
    );
    label.dataset.action = "toggle-summary";
    label.dataset.id = item.id;
    label.innerHTML = `<span class="category-swatch ${colorClass}"></span><strong></strong>`;
    label.querySelector("strong").textContent = pcNameLabels[item.pcName] || "メインPC";

    const band = createElement("button", `lifecycle-band ${colorClass}${isOverused ? " overused" : ""}`);
    band.type = "button";
    band.dataset.id = item.id;
    band.setAttribute("aria-pressed", String(isSelected));
    band.setAttribute("aria-label", `${item.partName || "パーツ"}の詳細を表示`);
    band.style.left = `${left}px`;
    band.style.width = `${width}px`;
    if (isOverused) {
      band.style.setProperty("--overuse-start", `${Math.min(Math.max(overuseStartPercent, 0), 100)}%`);
      band.classList.add("is-overused");
    }

    band.append(
      createElement("span", "band-name", item.partName || "商品名未入力"),
      createElement("span", "band-cost", (item.sale ? monthlyCostAt(item) : calculateMonthlyCost(item)) < 0 ? "" : formatMonthlyCost(item.sale ? monthlyCostAt(item) : calculateMonthlyCost(item)))
    );

    if (isOverused) {
      const plannedCostLabel = createElement(
        "span",
        "timeline-planned-cost-label",
        formatMonthlyCost(calculateMonthlyCost(item))
      );
      plannedCostLabel.style.left = `${labelWidth + ((plannedEndMonth - minMonth) / 12) * yearWidth}px`;
      row.appendChild(plannedCostLabel);
    }

    if (item.endOfUseDate && unusedPeriodWidth > 0) {
      const postEndBand = createElement("button", "post-end-band");
      postEndBand.type = "button";
      postEndBand.dataset.id = item.id;
      postEndBand.setAttribute("aria-pressed", String(isSelected));
      postEndBand.setAttribute("aria-label", `${item.partName || "パーツ"}の使わなかった期間`);
      if (item.sale) {
        const schedule = pcSaleSchedule(item);
        if (schedule) {
          postEndBand.setAttribute("aria-label", `${item.partName || "パーツ"}の売却後の配分期間`);
          markPurchaseEnd(postEndBand, schedule, schedule.cost ?? pcCostSchedule(item), endMonth, yearWidth);
          const amount = schedule.sale.method ? monthlyCostAt(item, timelineMarkerMonth()) : schedule.monthly;
          postEndBand.textContent = amount < 0 ? "" : formatMonthlyCost(amount);
        }
      }
      postEndBand.style.left = `${unusedPeriodLeft}px`;
      postEndBand.style.width = `${Math.max(unusedPeriodWidth, 2)}px`;
      row.appendChild(postEndBand);
    }

    const endLabelText = isOverused
      ? `${itemEndLabel(item, endMonth)} ${formatMonthlyCost(0)}`
      : itemEndLabel(item, endMonth);
    const endLabel = createElement("span", `timeline-end-label status-${status}`, endLabelText);
    endLabel.style.left = `${left + width + 10}px`;

    row.append(label, band, endLabel);
    rows.appendChild(row);
  }

  grid.appendChild(rows);
  renderAxis(grid, minYear, maxYear, "timeline-axis-bottom");
  scroll.appendChild(grid);
  elements.itemList.appendChild(scroll);
  renderTimelineIntervalHandles(grid);
  markerDayControls.sync();
  graphViewport = createTimelineGraphViewport(scroll, grid, {
    enablePanning: enableTimelineMousePanning, syncControls: () => markerDayControls.sync(),
  });
  graphViewport.setVisible(state.showPurchaseGraph);
  centerCurrentLine(scroll, minYear, maxYear);
}

function calculateSummaryAt(monthPosition) {
  const activeItems = summaryItems().filter(
    (item) => !isSummaryExcluded(item) && isActiveInSummaryAtTimelineMarker(item, monthPosition)
  );
  const purchaseTotal = activeItems.reduce((total, item) => total + Number(item.purchasePrice || 0), 0);
  const monthlyCost = activeItems.reduce((total, item) => total + Math.round(summaryMonthlyCost(item, monthPosition)), 0);
  return { activeItems, monthlyCost, purchaseTotal };
}

function renderSummary() {
  updateTimelineMarkerDate();
  if (!elements.summaryCount || !elements.summaryTotal || !elements.summaryMonthly) return;
  const { activeItems, monthlyCost, purchaseTotal } = calculateSummaryAt(timelineMarkerMonth());
  state.summaryItemIds = new Set(activeItems.map((item) => item.id));
  elements.itemList?.querySelectorAll(".timeline-row-label").forEach((label) => {
    label.classList.toggle("summary-included", state.summaryItemIds.has(label.dataset.id));
  });
  elements.summaryCount.textContent = activeItems.length + " 件";
  elements.summaryTotal.textContent = formatCurrency(purchaseTotal);
  elements.summaryMonthly.textContent = formatMonthlyCost(monthlyCost);
  purchaseGraph?.update(timelineMarkerMonth(), purchaseTotal);
}

function renderCategoryFilter() {
  if (!elements.categoryFilter) return;

  elements.categoryFilter.innerHTML = "";
  for (const option of pcNameOptions) {
    const isSelected = state.selectedPcNames.has(option.value);
    const button = createElement("button", `category-filter-button ${pcNameClassFromValue(option.value)}`);
    button.type = "button";
    button.dataset.pcName = option.value;
    button.setAttribute("aria-label", `${option.label}を${isSelected ? "非表示" : "表示"}`);
    button.setAttribute("aria-pressed", String(isSelected));
    button.title = option.label;
    elements.categoryFilter.appendChild(button);
  }
}

function render() {
  syncSelectedItem(visibleItems());
  renderCategoryFilter();
  renderSummary();
  renderTimeline();
  renderSpecList();
}

function specListPcName() {
  return normalizePcName(new URLSearchParams(window.location.search).get("pcName"));
}

function specListItems() {
  const pcName = specListPcName();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return sortItems(state.items).filter((item) => {
    const purchaseDate = parseDate(item.purchaseDate);
    const endOfUseDate = parseDate(item.endOfUseDate);
    return item.pcName === pcName &&
      !isSummaryExcluded(item) &&
      !item.hideFromTimeline &&
      purchaseDate !== null && purchaseDate <= today &&
      (!item.endOfUseDate || (endOfUseDate !== null && endOfUseDate > today)) &&
      (!item.sale || parseDate(item.sale.date) > today);
  });
}

function specListRows() {
  return specListItems().map((item) => ({
    partName: formatTextValue(item.partName),
    modelNumber: formatTextValue(item.modelNumber),
    specDetail: formatTextValue(item.specDetail),
    purchaseDate: formatTextValue(item.purchaseDate),
    purchasePrice: formatCurrency(item.purchasePrice),
    yearsOfUse: `${Number(item.yearsOfUse) || 0} 年`,
    endOfUseDate: formatTextValue(item.endOfUseDate),
    monthlyCost: formatMonthlyCost(calculateMonthlyCost(item)),
  }));
}

function openSpecListValueDialog(value) {
  const dialog = document.createElement("dialog");
  dialog.className = "item-name-dialog spec-value-dialog";

  const card = document.createElement("article");
  card.className = "item-name-dialog-card";

  const text = document.createElement("p");
  text.className = "dialog-item-meta spec-value-dialog-text";
  text.textContent = value;

  const actions = document.createElement("div");
  actions.className = "dialog-actions";

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "ghost-button";
  closeButton.textContent = "閉じる";

  closeButton.addEventListener("click", () => {
    dialog.close();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });

  actions.appendChild(closeButton);
  card.append(text, actions);
  dialog.appendChild(card);
  document.body.appendChild(dialog);
  dialog.showModal();
  closeButton.focus();
}

function renderSpecList() {
  if (!elements.specListContent) return;

  const pcName = specListPcName();
  const pcLabel = pcNameLabels[pcName] || pcNameLabels.main;
  const rows = specListRows();
  if (elements.specListTitle) {
    elements.specListTitle.textContent = `${pcLabel} スペック一覧`;
  }

  elements.specListContent.innerHTML = "";
  if (rows.length === 0) {
    const empty = createElement("div", "timeline-empty");
    empty.innerHTML = `
      <strong>表示できるパーツがありません</strong>
      <span>購入済みで現在使用中のパーツのうち、非表示・集計から除外に設定していないものが表示されます。</span>
    `;
    elements.specListContent.appendChild(empty);
    return;
  }

  const scroll = createElement("div", "spec-list-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("aria-label", "スペック一覧。横にスクロールできます。");

  const table = createElement("table", "spec-list-table");
  table.innerHTML = `
    <thead>
      <tr>
        <th>商品名</th>
        <th>型番</th>
        <th>スペック</th>
        <th>購入日</th>
        <th>購入価格</th>
        <th>使用年数</th>
        <th>使用終了日</th>
        <th>月額コスト</th>
      </tr>
    </thead>
    <tbody></tbody>
  `;

  const tbody = table.querySelector("tbody");
  const specPreviews = [];
  for (const row of rows) {
    const tr = document.createElement("tr");
    for (const key of [
      "partName",
      "modelNumber",
      "specDetail",
      "purchaseDate",
      "purchasePrice",
      "yearsOfUse",
      "endOfUseDate",
      "monthlyCost",
    ]) {
      const td = document.createElement("td");
      if (key === "specDetail") {
        const preview = createExpandableText(row.specDetail);
        td.appendChild(preview.element);
        specPreviews.push(preview);
      } else if (key === "partName") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "spec-list-value-button";
        button.textContent = row[key];
        button.title = row[key];
        button.addEventListener("click", () => {
          openSpecListValueDialog(row[key]);
        });
        td.appendChild(button);
      } else {
        td.textContent = row[key];
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }

  scroll.appendChild(table);
  elements.specListContent.append(scroll);
  specPreviews.forEach((preview) => preview.refresh());
}

function csvValue(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function specListCsv() {
  const pcLabel = pcNameLabels[specListPcName()] || pcNameLabels.main;
  const lines = [
    [csvValue(`${pcLabel} スペック一覧`)],
    [],
    ["商品名", "型番", "スペック", "購入日", "購入価格", "使用年数", "使用終了日", "月額コスト"].map(csvValue),
  ];

  for (const row of specListRows()) {
    lines.push([
      row.partName,
      row.modelNumber,
      row.specDetail,
      row.purchaseDate,
      row.purchasePrice,
      row.yearsOfUse,
      row.endOfUseDate,
      row.monthlyCost,
    ].map(csvValue));
  }

  return lines.map((line) => line.join(",")).join("\r\n");
}

function saveSpecListCsv() {
  renderSpecList();
  const pcName = specListPcName();
  const blob = new Blob([`\uFEFF${specListCsv()}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `pc-spec-list-${pcName}-${fileTimestamp()}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function validatePcItem(item) {
  if (!item.partName.trim()) return "商品名（パーツ）を入力してください。";
  if (!item.modelNumber.trim()) return "型番を入力してください。";
  if (!pcNameLabels[item.pcName]) return "分類（パソコン名）を選択してください。";
  if (!item.purchaseDate) return "購入日を入力してください。";
  if (!Number.isFinite(item.purchasePrice) || item.purchasePrice < 0) return "購入価格は0以上で入力してください。";
  if (!Number.isFinite(item.yearsOfUse) || item.yearsOfUse <= 0) return "使用予定年数は1以上で入力してください。";
  if (item.endOfUseDate && item.endOfUseDate < item.purchaseDate) {
    return "使用終了日は購入日以降の日付を入力してください。";
  }
  return null;
}

function collectPcItem() {
  const existingItem = state.items.find((item) => item.id === state.editingId);
  return normalizePcPartItem({
    id: elements.id.value || createId(),
    partName: elements.partName.value.trim(),
    modelNumber: elements.modelNumber.value.trim(),
    pcName: elements.pcName.value,
    specDetail: elements.specDetail.value.trim(),
    purchaseDate: elements.purchaseDate.value,
    purchasePrice: parseCurrencyInputValue(elements.purchasePrice.value),
    yearsOfUse: Number(elements.yearsOfUse.value),
    endOfUseDate: elements.endOfUseDate.value,
    sale: saleForm?.getSale() ?? null,
    monthlyCostRounding: formCostItem().monthlyCostRounding,
    memo: elements.memo.value.trim(),
    hideFromTimeline: elements.hideFromTimeline.checked,
    excludeFromSummary: Boolean(existingItem?.excludeFromSummary),
    createdAt: existingItem?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  });
}

function resetForm() {
  if (!elements.form) return;
  state.editingId = null;
  elements.form.reset();
  resetSpecPreview();
  resetMemoPreview();
  elements.id.value = "";
  elements.pcName.value = "main";
  elements.yearsOfUse.value = "10";
  elements.hideFromTimeline.checked = FROM_HIDDEN;
  elements.submitButton.textContent = "登録する";
  elements.formError.textContent = "";
  state.isDirty = false;
  saleForm?.setItem(null);
  updateCalculationResult();
}

function updateEndedUseStyle() {
  if (!elements.formPanel || !elements.endOfUseDate) return;
  elements.formPanel.classList.toggle("ended-use", Boolean(elements.endOfUseDate.value));
}

function fillForm(item) {
  if (!elements.form) return;
  state.editingId = item.id;
  elements.id.value = item.id;
  elements.partName.value = item.partName;
  elements.modelNumber.value = item.modelNumber;
  elements.pcName.value = item.pcName;
  elements.specDetail.value = item.specDetail;
  elements.purchaseDate.value = item.purchaseDate;
  elements.purchasePrice.value = item.purchasePrice;
  elements.yearsOfUse.value = item.yearsOfUse;
  elements.endOfUseDate.value = item.endOfUseDate;
  elements.memo.value = item.memo;
  resetSpecPreview();
  resetMemoPreview();
  elements.hideFromTimeline.checked = Boolean(item.hideFromTimeline);
  elements.submitButton.textContent = "更新する";
  elements.formError.textContent = "";
  saleForm?.setItem(item);
  updateEndedUseStyle();
  updateCalculationResult();
}

function formCostItem() {
  const existing = state.items.find((item) => item.id === state.editingId);
  return {
    purchaseDate: elements.purchaseDate.value,
    purchasePrice: parseCurrencyInputValue(elements.purchasePrice.value),
    yearsOfUse: Number(elements.yearsOfUse.value),
    endOfUseDate: elements.endOfUseDate.value,
    monthlyCostRounding: state.editingId ? existing?.monthlyCostRounding ?? null : "truncate-final",
  };
}

function updateCalculationResult() {
  if (!elements.calculationMonthlyCost) return;
  const purchasePrice = parseCurrencyInputValue(elements.purchasePrice.value);
  const item = formCostItem();
  const monthlyCost = calculateMonthlyCost(item);
  const schedule = pcCostSchedule(item);
  if (elements.calculationTotal) {
    elements.calculationTotal.textContent = formatCurrency(purchasePrice);
  }
  elements.calculationMonthlyCost.textContent = formatMonthlyCost(monthlyCost);
  if (elements.calculationAdjustment) {
    elements.calculationAdjustment.textContent = schedule ? formatCurrency(schedule.adjustment) : "—";
    const sold = saleForm?.getSale();
    const saleSchedule = sold && pcSaleSchedule({ ...item, sale: sold });
    if (saleSchedule?.sale.method) elements.calculationMonthlyCost.textContent = formatMonthlyCost(monthlyCostAt({ ...item, sale: sold }));
    elements.calculationAdjustmentNote.textContent = saleSchedule && !saleSchedule.sale.method
      ? saleSchedule.expired ? "売却前の最終月に調整済み" : "売却後の残額に引継ぎ（重複加算なし）"
      : schedule
      ? `${schedule.adjustment < 0 ? "最終月に差引" : "最終月に加算"}（最終月 ${formatMonthlyCost(schedule.finalMonthly)}）`
      : "最終月に調整";
  }
  saleForm?.refresh();
}

async function refreshItems() {
  if (!state.uid) return;
  state.items = await loadStorageItems(state.uid);
  render();
  if (state.editingId && elements.form) {
    const item = state.items.find((currentItem) => currentItem.id === state.editingId);
    if (item) fillForm(item);
  }
}

function selectedItem() {
  return visibleItems().find((item) => item.id === state.selectedItemId) ?? null;
}

function openItemDialog(item) {
  if (!item || !elements.itemDialog) return;
  elements.dialogItemName.textContent = item.partName || "商品名未入力";
  elements.dialogItemMeta.textContent =
    `${pcNameLabels[item.pcName] || "メインPC"} / 型番: ${item.modelNumber || "未入力"} / ${formatMonthlyCost(item.sale ? monthlyCostAt(item) : calculateMonthlyCost(item))}${item.sale ? " / 売却済み" : ""}`;
  elements.itemDialog.showModal();
}

function selectItem(itemId) {
  state.selectedItemId = itemId;
  renderTimeline();
  openItemDialog(selectedItem());
}

async function toggleSummaryExclusion(itemId) {
  const item = state.items.find((currentItem) => currentItem.id === itemId);
  if (!item || !state.uid) return;
  const shouldExclude = !isSummaryExcluded(item);

  try {
    await saveStorageItem(state.uid, {
      ...item,
      excludeFromSummary: shouldExclude,
    });
    await refreshItems();
    showSummaryToggleMessage(shouldExclude ? "月額合計から除外しました" : "月額合計に含めました");
  } catch (error) {
    showError(error, "集計対象の切り替えに失敗しました。");
  }
}

function showSummaryToggleMessage(message) {
  const dialog = document.createElement("dialog");
  dialog.className = "item-name-dialog";

  const card = document.createElement("article");
  card.className = "item-name-dialog-card";

  const text = document.createElement("p");
  text.className = "dialog-item-meta";
  text.textContent = message;

  card.append(text);
  dialog.append(card);
  document.body.append(dialog);

  const closeDialog = () => {
    if (dialog.open) dialog.close();
  };

  dialog.addEventListener("click", closeDialog);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.showModal();
  window.setTimeout(closeDialog, 1400);
}

function summaryToggleTarget(target) {
  if (!(target instanceof HTMLElement)) return null;
  const summaryToggle = target.closest("[data-action='toggle-summary']");
  return summaryToggle instanceof HTMLElement ? summaryToggle : null;
}

function timelineMarkerDragTarget(target) {
  if (!(target instanceof HTMLElement)) return null;
  const handle = target.closest("[data-action='drag-current-line']");
  return handle instanceof HTMLElement ? handle : null;
}

function timelineMonthFromClientX(clientX, scroll, minYear, maxYear) {
  const { labelWidth, yearWidth } = timelineLayout();
  const rect = scroll.getBoundingClientRect();
  const minMonth = minYear * 12;
  const maxMonth = maxYear * 12;
  const x = scroll.scrollLeft + clientX - rect.left;
  const monthPosition = minMonth + ((x - labelWidth) / yearWidth) * 12;
  const lastPosition = maxMonth - 1 / 31;
  return snapToDayPosition(Math.min(Math.max(monthPosition, minMonth), lastPosition));
}

function applyTimelineMarkerDragPosition(drag) {
  state.timelineMarkerMonth = timelineMonthFromClientX(drag.clientX, drag.scroll, drag.minYear, drag.maxYear);
  const position = currentLinePosition(drag.minYear, drag.maxYear);
  if (position !== null) {
    elements.itemList.querySelectorAll(".timeline-current-line").forEach((line) => { line.style.left = `${position}px`; });
    drag.handles.forEach((handle) => {
      handle.style.left = `${position}px`;
    });
  }
  renderSummary();
  markerDayControls.sync();
  markerDateTooltip.update();
}

function moveTimelineMarkerByDay(delta, handle) {
  const grid = handle.closest(".timeline-grid");
  if (!grid) return false;
  const minYear = Number(grid.dataset.minYear);
  const maxYear = Number(grid.dataset.maxYear);
  const previous = timelineMarkerMonth();
  state.timelineMarkerMonth = shiftTimelineDay(previous, delta, minYear, maxYear);
  const position = currentLinePosition(minYear, maxYear);
  elements.itemList.querySelectorAll(".timeline-current-line").forEach((line) => { line.style.left = position + "px"; });
  elements.itemList.querySelectorAll(".timeline-current-handle").forEach((currentHandle) => {
    currentHandle.style.left = position + "px";
  });
  renderSummary();
  markerDayControls.sync();
  const scroll = grid.closest(".timeline-scroll");
  if (scroll) {
    const { labelWidth } = timelineLayout();
    if (position < scroll.scrollLeft + labelWidth + 70) {
      scroll.scrollLeft = Math.max(0, position - labelWidth - 70);
    } else if (position > scroll.scrollLeft + scroll.clientWidth - 70) {
      scroll.scrollLeft = position - scroll.clientWidth + 70;
    }
  }
  markerDateTooltip.show(handle);
  return state.timelineMarkerMonth !== previous;
}

function timelineMarkerAutoScrollSpeed(drag) {
  const rect = drag.scroll.getBoundingClientRect();
  const leftDistance = drag.clientX - rect.left;
  const rightDistance = rect.right - drag.clientX;
  const edge = TIMELINE_MARKER_AUTO_SCROLL_EDGE_PX;
  const maxSpeed = TIMELINE_MARKER_AUTO_SCROLL_MAX_PX;

  if (leftDistance < edge) {
    return -Math.ceil(((edge - Math.max(leftDistance, 0)) / edge) * maxSpeed);
  }
  if (rightDistance < edge) {
    return Math.ceil(((edge - Math.max(rightDistance, 0)) / edge) * maxSpeed);
  }
  return 0;
}

function timelineMarkerVerticalAutoScrollSpeed(drag) {
  const edge = TIMELINE_MARKER_VERTICAL_AUTO_SCROLL_EDGE_PX;
  const maxSpeed = TIMELINE_MARKER_VERTICAL_AUTO_SCROLL_MAX_PX;
  if (drag.scroll.classList.contains("timeline-graph-header-scroll")) return 0;
  const graphHeader = drag.scroll.classList.contains("timeline-band-scroll") ? drag.scroll.previousElementSibling : null;
  const topDistance = drag.clientY - (graphHeader?.getBoundingClientRect().bottom ?? 0);
  const bottomDistance = window.innerHeight - drag.clientY;

  if (topDistance < edge) {
    return -Math.ceil(((edge - Math.max(topDistance, 0)) / edge) * maxSpeed);
  }
  if (bottomDistance < edge) {
    return Math.ceil(((edge - Math.max(bottomDistance, 0)) / edge) * maxSpeed);
  }
  return 0;
}

function stopTimelineMarkerAutoScroll(drag) {
  if (!drag?.autoScrollFrame) return;
  cancelAnimationFrame(drag.autoScrollFrame);
  drag.autoScrollFrame = null;
}

function startTimelineMarkerAutoScroll(drag) {
  if (drag.autoScrollFrame) return;

  const scroll = () => {
    if (state.timelineMarkerDrag !== drag || !drag.isDragging) {
      stopTimelineMarkerAutoScroll(drag);
      return;
    }

    const horizontalSpeed = timelineMarkerAutoScrollSpeed(drag);
    const verticalSpeed = timelineMarkerVerticalAutoScrollSpeed(drag);
    if (horizontalSpeed === 0 && verticalSpeed === 0) {
      stopTimelineMarkerAutoScroll(drag);
      return;
    }

    const beforeScrollLeft = drag.scroll.scrollLeft;
    const beforeScrollY = window.scrollY;
    const maxScrollLeft = Math.max(drag.scroll.scrollWidth - drag.scroll.clientWidth, 0);
    drag.scroll.scrollLeft = Math.min(Math.max(beforeScrollLeft + horizontalSpeed, 0), maxScrollLeft);
    if (verticalSpeed !== 0) {
      window.scrollBy(0, verticalSpeed);
    }

    if (drag.scroll.scrollLeft === beforeScrollLeft && window.scrollY === beforeScrollY) {
      stopTimelineMarkerAutoScroll(drag);
      return;
    }

    applyTimelineMarkerDragPosition(drag);
    drag.autoScrollFrame = requestAnimationFrame(scroll);
  };

  drag.autoScrollFrame = requestAnimationFrame(scroll);
}

function updateTimelineMarkerDrag(event) {
  const drag = state.timelineMarkerDrag;
  if (!drag?.isDragging) return;

  drag.clientX = event.clientX;
  drag.clientY = event.clientY;
  applyTimelineMarkerDragPosition(drag);

  if (timelineMarkerAutoScrollSpeed(drag) === 0 && timelineMarkerVerticalAutoScrollSpeed(drag) === 0) {
    stopTimelineMarkerAutoScroll(drag);
  } else {
    startTimelineMarkerAutoScroll(drag);
  }
}

function clearTimelineMarkerDrag() {
  const drag = state.timelineMarkerDrag;
  if (!drag) return;

  window.clearTimeout(drag.timer);
  stopTimelineMarkerAutoScroll(drag);
  if (drag.isDragging) {
    drag.line.classList.remove("dragging");
    drag.handles.forEach((handle) => handle.classList.remove("dragging"));
    try {
      drag.handle.releasePointerCapture(drag.pointerId);
    } catch (_error) {
      // Pointer capture may already be released by the browser.
    }
  }
  state.timelineMarkerDrag = null;
  markerDateTooltip.hide();
}

function beginTimelineMarkerDrag(event, drag) {
  markerDateTooltip.show(drag.handle);
  drag.isDragging = true;
  drag.line.classList.add("dragging");
  drag.handles.forEach((handle) => handle.classList.add("dragging"));
  drag.handle.setPointerCapture?.(event.pointerId);
  updateTimelineMarkerDrag(event);
}

function startTimelineMarkerDrag(event) {
  if (event.pointerType === "mouse" && event.button !== 0) return;

  const handle = timelineMarkerDragTarget(event.target);
  if (!handle) return;

  const grid = handle.closest(".timeline-grid");
  const scroll = handle.closest(".timeline-scroll");
  if (!(grid instanceof HTMLElement) || !(scroll instanceof HTMLElement)) return;

  const line = grid.querySelector(".timeline-current-line");
  if (!(line instanceof HTMLElement)) return;

  const drag = {
    handle,
    handles: [...elements.itemList.querySelectorAll(".timeline-current-handle")],
    line,
    scroll,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    clientX: event.clientX,
    clientY: event.clientY,
    minYear: Number(grid.dataset.minYear),
    maxYear: Number(grid.dataset.maxYear),
    isDragging: false,
    timer: 0,
    autoScrollFrame: null,
  };
  if (!Number.isFinite(drag.minYear) || !Number.isFinite(drag.maxYear)) return;

  clearTimelineMarkerDrag();
  state.timelineMarkerDrag = drag;

  if (event.pointerType === "mouse") {
    event.preventDefault();
    beginTimelineMarkerDrag(event, drag);
    return;
  }

  drag.timer = window.setTimeout(() => {
    beginTimelineMarkerDrag(event, drag);
  }, TIMELINE_MARKER_LONG_PRESS_MS);
}

function moveTimelineMarkerDrag(event) {
  const drag = state.timelineMarkerDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;

  if (!drag.isDragging) {
    const movedX = Math.abs(event.clientX - drag.startX);
    const movedY = Math.abs(event.clientY - drag.startY);
    if (movedX > SUMMARY_TOGGLE_MOVE_CANCEL_PX || movedY > SUMMARY_TOGGLE_MOVE_CANCEL_PX) {
      clearTimelineMarkerDrag();
    }
    return;
  }

  event.preventDefault();
  updateTimelineMarkerDrag(event);
}

function endTimelineMarkerDrag(event) {
  if (!state.timelineMarkerDrag || state.timelineMarkerDrag.pointerId !== event.pointerId) return;
  clearTimelineMarkerDrag();
}

function resetTimelineMarkerToCurrentMonth(event) {
  if (!timelineMarkerDragTarget(event.target)) return;
  event.preventDefault();
  clearTimelineMarkerDrag();
  state.timelineMarkerMonth = currentMonthIndex();
  renderSummary();
  renderTimeline();
}

function clearSummaryToggleLongPress() {
  if (!state.summaryToggleLongPress) return;
  window.clearTimeout(state.summaryToggleLongPress.timer);
  state.summaryToggleLongPress = null;
}

function startSummaryToggleLongPress(event) {
  if (event.pointerType === "mouse" && event.button !== 0) return;

  const summaryToggle = summaryToggleTarget(event.target);
  const itemId = summaryToggle?.dataset.id;
  if (!summaryToggle || !itemId) return;

  clearSummaryToggleLongPress();
  state.summaryToggleLongPress = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    timer: window.setTimeout(() => {
      state.summaryToggleLongPress = null;
      toggleSummaryExclusion(itemId);
    }, SUMMARY_TOGGLE_LONG_PRESS_MS),
  };
}

function cancelSummaryToggleLongPress(event) {
  if (!state.summaryToggleLongPress || state.summaryToggleLongPress.pointerId !== event.pointerId) return;
  clearSummaryToggleLongPress();
}

function cancelMovedSummaryToggleLongPress(event) {
  const longPress = state.summaryToggleLongPress;
  if (!longPress || longPress.pointerId !== event.pointerId) return;

  const movedX = Math.abs(event.clientX - longPress.startX);
  const movedY = Math.abs(event.clientY - longPress.startY);
  if (movedX > SUMMARY_TOGGLE_MOVE_CANCEL_PX || movedY > SUMMARY_TOGGLE_MOVE_CANCEL_PX) {
    clearSummaryToggleLongPress();
  }
}

function clearPcFilterLongPress() {
  if (!state.pcFilterLongPress) return;
  window.clearTimeout(state.pcFilterLongPress.timer);
  state.pcFilterLongPress = null;
}

function cancelPcFilterLongPress(event) {
  if (!state.pcFilterLongPress || state.pcFilterLongPress.pointerId !== event.pointerId) return;
  clearPcFilterLongPress();
}

function cancelMovedPcFilterLongPress(event) {
  const longPress = state.pcFilterLongPress;
  if (!longPress || longPress.pointerId !== event.pointerId) return;

  const movedX = Math.abs(event.clientX - longPress.startX);
  const movedY = Math.abs(event.clientY - longPress.startY);
  if (movedX > PC_FILTER_MOVE_CANCEL_PX || movedY > PC_FILTER_MOVE_CANCEL_PX) {
    clearPcFilterLongPress();
  }
}

function showError(error, fallback) {
  if (elements.authError) {
    elements.authError.textContent = firebaseErrorMessage(error, fallback);
  }
}

if (elements.form) {
  elements.form.addEventListener("input", updateCalculationResult);
  elements.form.addEventListener("change", updateCalculationResult);
  elements.form.addEventListener("input", () => {
    state.isDirty = true;
  });
  elements.form.addEventListener("change", () => {
    state.isDirty = true;
  });
  elements.endOfUseDate.addEventListener("input", updateEndedUseStyle);

  elements.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    elements.formError.textContent = "";
    elements.authError.textContent = "";

    if (!state.uid) {
      elements.formError.textContent = "ログイン状態を確認できません。もう一度ログインしてください。";
      return;
    }

    const saleError = saleForm?.validationError();
    if (saleError) {
      elements.formError.textContent = saleError;
      return;
    }
    const item = collectPcItem();
    const validation = validatePcItem(item);
    if (validation) {
      elements.formError.textContent = validation;
      return;
    }

    try {
      state.isBusy = true;
      elements.submitButton.disabled = true;
      await saveStorageItem(state.uid, item);
      if (shouldShowHiddenTimelineNotice(item)) {
        await showHiddenTimelineNoticeDialog();
      }
      state.isDirty = false;
      window.location.href = LIST_URL;
    } catch (error) {
      elements.formError.textContent = firebaseErrorMessage(error, "パーツ情報の保存に失敗しました。");
    } finally {
      state.isBusy = false;
      elements.submitButton.disabled = false;
    }
  });

  elements.toListButton.addEventListener("click", () => {
    window.location.href = LIST_URL;
  });
}

if (elements.createButton) {
  elements.createButton.addEventListener("click", () => {
    window.location.href = TIMELINE_MODE === "hidden" ? "form.html?from=hidden" : "form.html";
  });
}

if (elements.categoryFilter) {
  elements.categoryFilter.addEventListener("click", (event) => {
    if (state.ignoreNextCategoryClick) {
      state.ignoreNextCategoryClick = false;
      event.preventDefault();
      return;
    }

    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const button = target.closest(".category-filter-button");
    if (!(button instanceof HTMLButtonElement)) return;

    const pcName = button.dataset.pcName;
    if (!pcName) return;

    if (state.selectedPcNames.has(pcName)) {
      state.selectedPcNames.delete(pcName);
    } else {
      state.selectedPcNames.add(pcName);
    }

    render();
  });

  elements.categoryFilter.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const button = target.closest(".category-filter-button");
    if (!(button instanceof HTMLButtonElement)) return;

    const pcName = button.dataset.pcName;
    if (!pcName) return;

    clearPcFilterLongPress();
    state.pcFilterLongPress = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      timer: window.setTimeout(() => {
        state.pcFilterLongPress = null;
        state.ignoreNextCategoryClick = true;
        window.location.href = `specs.html?pcName=${encodeURIComponent(pcName)}&summaryMonth=${encodeURIComponent(state.timelineMarkerMonth)}`;
      }, PC_FILTER_LONG_PRESS_MS),
    };
  });

  elements.categoryFilter.addEventListener("pointerup", cancelPcFilterLongPress);
  elements.categoryFilter.addEventListener("pointercancel", cancelPcFilterLongPress);
  elements.categoryFilter.addEventListener("pointerleave", cancelPcFilterLongPress);
  elements.categoryFilter.addEventListener("pointermove", cancelMovedPcFilterLongPress);
}

elements.purchaseGraphButton?.addEventListener("click", () => {
  state.showPurchaseGraph = !state.showPurchaseGraph;
  elements.purchaseGraphButton.setAttribute("aria-expanded", String(state.showPurchaseGraph));
  purchaseGraph?.setVisible(state.showPurchaseGraph);
  graphViewport?.setVisible(state.showPurchaseGraph);
  markerDateTooltip.update();
});

if (elements.hiddenButton) {
  elements.hiddenButton.addEventListener("click", () => {
    window.location.href = "hidden.html";
  });
}

if (elements.settingsButton) {
  elements.settingsButton.addEventListener("click", () => {
    window.location.href = TIMELINE_MODE === "hidden" ? "../settings.html?from=pc-hidden" : "../settings.html?from=pc";
  });
}

if (elements.backButton && !elements.specListContent) {
  elements.backButton.addEventListener("click", () => {
    window.location.href = TIMELINE_MODE === "hidden" ? "index.html" : "../list.html";
  });
}

if (elements.helpButton && elements.helpDialog && elements.helpCloseButton) {
  elements.helpButton.addEventListener("click", () => {
    elements.helpDialog.showModal();
  });

  elements.helpCloseButton.addEventListener("click", () => {
    elements.helpDialog.close();
  });

  elements.helpDialog.addEventListener("click", (event) => {
    if (event.target === elements.helpDialog) elements.helpDialog.close();
  });
}

if (elements.itemList) {
  elements.itemList.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const band = target.closest(".lifecycle-band, .post-end-band");
    if (!(band instanceof HTMLButtonElement)) return;
    selectItem(band.dataset.id ?? "");
  });

  elements.itemList.addEventListener("pointerdown", startTimelineMarkerDrag);
  elements.itemList.addEventListener("pointermove", moveTimelineMarkerDrag);
  elements.itemList.addEventListener("pointerup", endTimelineMarkerDrag);
  elements.itemList.addEventListener("pointercancel", endTimelineMarkerDrag);
  elements.itemList.addEventListener("pointerleave", endTimelineMarkerDrag);
  elements.itemList.addEventListener("dblclick", resetTimelineMarkerToCurrentMonth);
  elements.itemList.addEventListener("pointerdown", startSummaryToggleLongPress);
  elements.itemList.addEventListener("pointerup", cancelSummaryToggleLongPress);
  elements.itemList.addEventListener("pointercancel", cancelSummaryToggleLongPress);
  elements.itemList.addEventListener("pointerleave", cancelSummaryToggleLongPress);
  elements.itemList.addEventListener("pointermove", cancelMovedSummaryToggleLongPress);
}

if (elements.dialogEditButton) {
  elements.dialogEditButton.addEventListener("click", () => {
    const item = selectedItem();
    if (!item) return;
    window.location.href = `form.html?id=${encodeURIComponent(item.id)}${TIMELINE_MODE === "hidden" ? "&from=hidden" : ""}`;
  });
}

if (elements.dialogDeleteButton) {
  elements.dialogDeleteButton.addEventListener("click", async () => {
    const item = selectedItem();
    if (!item || !state.uid) return;
    const shouldDelete = confirm(`「${item.partName}」を削除しますか？`);
    if (!shouldDelete) return;

    try {
      elements.dialogDeleteButton.disabled = true;
      await removeStorageItem(state.uid, item.id);
      elements.itemDialog.close();
      state.selectedItemId = null;
      await refreshItems();
      if (state.editingId === item.id) resetForm();
    } catch (error) {
      showError(error, "パーツ情報の削除に失敗しました。");
    } finally {
      elements.dialogDeleteButton.disabled = false;
    }
  });
}

if (elements.dialogCloseButton) {
  elements.dialogCloseButton.addEventListener("click", () => {
    elements.itemDialog.close();
  });
}

if (elements.backButton && elements.specListContent) {
  elements.backButton.addEventListener("click", () => {
    window.location.href = "index.html";
  });
}

if (elements.specSaveButton) {
  elements.specSaveButton.addEventListener("click", saveSpecListCsv);
}

if (elements.specListContent) {
  let dateRefreshTimer;
  const scheduleDateRefresh = () => {
    window.clearTimeout(dateRefreshTimer);
    const now = new Date();
    const nextDay = new Date(now);
    nextDay.setHours(24, 0, 0, 0);
    dateRefreshTimer = window.setTimeout(refreshCurrentSpecs, nextDay.getTime() - now.getTime());
  };
  const refreshCurrentSpecs = () => {
    renderSpecList();
    scheduleDateRefresh();
  };
  window.addEventListener("focus", refreshCurrentSpecs);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshCurrentSpecs();
  });
  scheduleDateRefresh();
}

if (elements.itemDialog) {
  elements.itemDialog.addEventListener("click", (event) => {
    if (event.target === elements.itemDialog) elements.itemDialog.close();
  });
}

window.addEventListener("resize", () => {
  window.clearTimeout(state.resizeTimer);
  state.resizeTimer = window.setTimeout(renderTimeline, 120);
});

if (elements.form) {
  saleForm = createPcSaleForm({
    form: elements.form,
    getItem: formCostItem,
    setEndOfUseDate: (value) => { elements.endOfUseDate.value = value; updateEndedUseStyle(); },
    onChange: () => { state.isDirty = true; updateCalculationResult(); },
  });
}
updateCalculationResult();
updateEndedUseStyle();
updateTimelineMarkerDate();
renderCategoryFilter();
renderLoadingTimeline();

async function initializePcManagement(user) {
  if (isLocalMode()) {
    state.uid = "local";
  } else if (!user) {
    window.location.href = "../login.html";
    return;
  } else {
    state.uid = user.uid;
  }

  if (elements.authError) elements.authError.textContent = "";

  try {
    if (!elements.form) {
      await refreshItems();
      return;
    }

    if (!state.editingId) {
      elements.hideFromTimeline.checked = FROM_HIDDEN;
      elements.submitButton.textContent = "登録する";
      elements.pcName.value = "main";
      elements.yearsOfUse.value = elements.yearsOfUse.value || "10";
      updateEndedUseStyle();
      updateCalculationResult();
      state.isDirty = false;
      return;
    }

    state.items = await loadStorageItems(state.uid);
    const item = state.items.find((currentItem) => currentItem.id === state.editingId);
    if (!item) {
      elements.authError.textContent = "編集対象が見つかりません。";
      return;
    }
    fillForm(item);
    state.isDirty = false;
  } catch (error) {
    showError(error, "パーツ情報の取得に失敗しました。");
  }
}

if (isLocalMode()) {
  initializePcManagement(null);
} else {
  onAuthChanged(initializePcManagement);
}

registerServiceWorker();
