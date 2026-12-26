import { dateMonthPosition } from "./monthly-summary.js?v=158";
import { endOfPeriod } from "./pc-sale.js?v=166";

export function markPurchaseEnd(band, sale, purchase, bandStart, yearWidth) {
  if (!purchase) return;
  // Like the band itself, the boundary is the day after the inclusive closing date.
  const end = endOfPeriod(purchase.finalPeriod);
  const position = dateMonthPosition(end);
  if (end <= sale.sold || position <= bandStart || end >= sale.end) return;
  const offset = (position - bandStart) / 12 * yearWidth;
  band.style.setProperty("--purchase-end-x", offset + "px");
  band.classList.add("has-purchase-end");
}
