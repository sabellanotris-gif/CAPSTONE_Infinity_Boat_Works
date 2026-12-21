// Shared rules for which orders count as money and which still owe a balance.

const BILLABLE_STATUSES = new Set(["Approved", "In Progress", "Completed"]);

// Contract-signing, pending, rejected, cancelled and revision stages are not
// revenue yet — no approved money has been collected for them.
export function isBillableOrder(o) {
    if (!o) return false;
    const status = String(o.status || "");
    if (String(o.reviewStatus || "").toLowerCase() === "rejected") return false;
    return BILLABLE_STATUSES.has(status);
}

export function billableOrders(orders) {
    return (Array.isArray(orders) ? orders : []).filter(isBillableOrder);
}

export function isClosedOrder(o) {
    if (!o) return false;
    const status = String(o.status || "");
    return /reject|cancel/i.test(status) || status === "Completed" ||
        String(o.reviewStatus || "").toLowerCase() === "rejected";
}

export function cleanPrice(val) {
    return parseFloat(String(val == null ? "" : val).replace(/[₱,$\s]/g, "")) || 0;
}

// Only approved payments tied to an order that can actually generate revenue.
export function collectedRevenue(orders, payments) {
    const billable = billableOrders(orders);
    const ids = new Set(billable.map(o => String(o.orderId || o.id)).filter(Boolean));
    const names = new Set(billable.map(o => String(o.boatName || "").toLowerCase()).filter(Boolean));
    return (Array.isArray(payments) ? payments : [])
        .filter(p => String(p.status || "") === "Approved")
        .filter(p => ids.has(String(p.orderId || "")) || names.has(String(p.boatName || "").toLowerCase()))
        .reduce((s, p) => s + cleanPrice(p.amountPaid ?? p.amount ?? p.amount ?? 0), 0);
}

// Rejected/cancelled orders never display an outstanding balance, even if an
// older database row still carries one.
export function displayBalance(order) {
    if (isClosedOrder(order)) return 0;
    return Math.max(0, cleanPrice(order?.remainingBalance));
}
