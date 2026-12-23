// ============================================================
// Installment payment schedule builder.
// Used when an order has a contractSchedule (signing date) and
// paymentMethod "Installment". Produces the agreed schedule:
//   Phase 1: 30% — due on the contract signing date
//   Phase 2: 40% — due 4 months after signing
//   Phase 3: 30% — due 6 months after signing
// Phase 1 starts as "Due"; phases 2/3 start as "Locked"
// (they only become "Due" once the milestone is approved).
// ============================================================

export function addMonths(dateStr, months) {
    const d = new Date(dateStr + "T00:00:00Z");
    if (isNaN(d.getTime())) return null;
    d.setUTCMonth(d.getUTCMonth() + months);
    return d.toISOString().slice(0, 10);
}

function toAmount(value) {
    if (value == null) return 0;
    const n = parseFloat(String(value).replace(/[^0-9.]/g, ""));
    return isNaN(n) ? 0 : n;
}

function buildPhase(phase, percentage, amount, dueDate) {
    return {
        phase,
        percentage,
        amount: Math.round(amount),
        dueDate,
        status: phase === 1 ? "Due" : "Locked",
        unlockedAt: null,
        paidAt: null,
        reminderSentAt: null,
        dueNoticeSentAt: null
    };
}

// order: { boatPrice, paymentMethod, contractSchedule }
// contractSchedule: { date, time, location, notes, signature }
export function buildPaymentSchedule(order) {
    if (!order || order.paymentMethod !== "Installment") return null;
    const schedule = order.contractSchedule;
    if (!schedule || !schedule.date) return null;

    const total = toAmount(order.boatPrice);
    if (!total) return null;

    const signingDate = schedule.date;
    return {
        type: "installment",
        phases: [
            buildPhase(1, 30, total * 0.3, signingDate),
            buildPhase(2, 40, total * 0.4, addMonths(signingDate, 4)),
            buildPhase(3, 30, total * 0.3, addMonths(signingDate, 6))
        ]
    };
}
