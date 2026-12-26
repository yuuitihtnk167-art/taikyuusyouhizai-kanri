import assert from "node:assert/strict";
import { test } from "node:test";
import { markPurchaseEnd } from "../js/services/timeline-purchase-end.js";
import { durableCostSchedule, durableSaleSchedule } from "../js/services/durable-cost.js";
import { pcCostSchedule, pcSaleSchedule, pcSaleItemWithRecord, saleDate } from "../js/services/pc-sale.js";
import { dateMonthPosition } from "../js/services/monthly-summary.js";

const base = { purchasePrice: 120000, purchaseDate: "2025-02-20", yearsOfUse: 1, monthlyCostRounding: "truncate-final" };
const sold = (item, date, months = 120) => pcSaleItemWithRecord(item, { date, months, amount: 36000 });

for (const [name, costFor, saleFor] of [
  ["durable", durableCostSchedule, durableSaleSchedule],
  ["PC", pcCostSchedule, pcSaleSchedule],
]) {
  function markers(item, yearWidth) {
    const sale = saleFor(item);
    const positions = [];
    const classes = [];
    const band = {
      style: { setProperty(key, value) {
        assert.equal(key, "--purchase-end-x");
        positions.push(value);
      } },
      classList: { add: value => classes.push(value) },
    };
    markPurchaseEnd(band, sale, sale.cost ?? costFor(item), dateMonthPosition(saleDate(item.endOfUseDate)), yearWidth);
    assert.deepEqual(classes, positions.map(() => "has-purchase-end"));
    return positions;
  }

  test(name + " marker uses the original adjusted closing boundary and the band's own scale", () => {
    // Sunday 15 Feb 2026 moves the start to Friday 13th. The last debit closes on the 12th.
    for (const width of [120, 360]) {
      for (const yearsOfUse of [1, 3, 5]) {
        const purchaseDate = (2026 - yearsOfUse) + "-02-20";
        const item = sold({ ...base, purchaseDate, yearsOfUse }, "2025-08-01");
        const [position, ...extra] = markers(item, width);
        assert.equal(extra.length, 0);
        assert.ok(Math.abs(parseFloat(position) - (6 + 12 / 28) * width / 12) < 1e-7);
      }
    }
    const manual = sold({ ...base, endOfUseDate: "2025-06-01" }, "2025-08-01");
    assert.ok(Math.abs(parseFloat(markers(manual, 120)[0]) - (8 + 12 / 28) * 10) < 1e-7);
  });

  test(name + " omits boundaries outside or exactly at the ends of the sale band", () => {
    assert.deepEqual(markers(sold(base, "2025-08-01", 2), 120), []);
    assert.deepEqual(markers(sold(base, "2026-02-13"), 120), []);
    assert.deepEqual(markers(sold({ ...base, endOfUseDate: "2025-06-01" }, "2026-03-01"), 120), []);
    assert.equal(markers(sold(base, "2026-02-12"), 360).length, 1);
    const legacy = { ...base, endOfUseDate: "2025-08-01", sale: { date: "2025-08-01", amount: 12000 } };
    assert.deepEqual(markers(legacy, 120), []);
  });
}
