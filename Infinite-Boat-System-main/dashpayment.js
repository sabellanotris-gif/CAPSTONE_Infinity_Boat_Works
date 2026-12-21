import { supabase, handleDbError, sendEmailNotification, API_BASE } from "./supabase.js";
import { companyBanks } from "./bankConfig.js";

window.handleLogout = async function () {
  await supabase.auth.signOut();
  localStorage.clear();
  sessionStorage.clear();
  window.location.href = "index.html";
};

// Session & role guard
(async () => {
  await window.requireRole(["admin", "manager"]);
})();

const WORKER_REGISTRY = [
  { name: "Juan dela Cruz", specialty: "Builder" },
  { name: "Carlos Dimagiba", specialty: "Builder" },
  { name: "Rogelio Santos", specialty: "Builder" },
  { name: "Efren Del Rosario", specialty: "Builder" },
  { name: "Nestor Aquino", specialty: "Builder" },
  { name: "Danilo Ramos", specialty: "Builder" },
  { name: "Ramon Salazar", specialty: "Welder" },
  { name: "Francisco Lopez", specialty: "Welder" },
  { name: "Rodel Garcia", specialty: "Welder" },
  { name: "Engr. Maria Santos", specialty: "Engineer" },
  { name: "Engr. Robert Lim", specialty: "Engineer" },
  { name: "Pedro Reyes", specialty: "Electrician" },
  { name: "Jose Mercado", specialty: "Electrician" },
  { name: "Antonio Bautista", specialty: "Painter" },
  { name: "Jorge Villanueva", specialty: "Painter" },
  { name: "Miguel Torres", specialty: "Fiberglass Specialist" },
  { name: "Ricardo Navarro", specialty: "Fiberglass Specialist" },
  { name: "Alfredo Mendoza", specialty: "Fiberglass Specialist" },
  { name: "Ernesto Castillo", specialty: "Fiberglass Specialist" },
  { name: "Benjamin Ocampo", specialty: "Fiberglass Specialist" },
  { name: "Leonardo Cruz", specialty: "Mechanic" },
  { name: "Mario Fernandez", specialty: "Mechanic" },
  { name: "Engr. Sofia Ramirez", specialty: "Quality Inspector" },
];

async function ensureWorkerRegistry() {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    const res = await fetch(API_BASE + "/workers/seed", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {})
      },
      body: JSON.stringify({ workers: WORKER_REGISTRY.map(w => ({ name: w.name, specialty: w.specialty })) })
    });
    const result = await res.json();
    if (result.seeded) {
      console.log("[WORKERS] Seeded " + result.count + " workers");
    } else if (result.reason === "already seeded") {
      // already seeded, nothing to do
    } else {
      console.error("[WORKERS] Seed failed:", result.error || result);
    }
  } catch (err) {
    console.error("[WORKERS] Seed error:", err);
  }
}

let payments = [];

const paymentContainer = document.getElementById("paymentContainer");
const totalPayments = document.getElementById("totalPayments");
const approvedPayments = document.getElementById("approvedPayments");
const pendingPayments = document.getElementById("pendingPayments");


/* =========================================================
   HELPERS
========================================================= */

function getPaymentStatus(pay) {
    return pay.status || pay.paymentStatus || 'Pending';
}

function getProofImage(pay) {
    return pay.proofImage || pay.paymentProof || '';
}

function fmt(num) {
    return '₱' + Number(num).toLocaleString();
}

function parseAmount(str) {
    return parseFloat(String(str || '0').replace(/[₱,]/g, '')) || 0;
}

function escapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizePayment(p) {
    if (!p) return p;
    p.amountPaid   = p.amountPaid ?? p.amount ?? 0;
    p.bankName     = p.bankName ?? p.bank ?? '';
    p.paymentPhase = p.paymentPhase ?? p.phase ?? '';
    p.referenceNumber = p.referenceNumber ?? p.reference ?? '';
    p.submittedDate = p.submittedDate ?? p.createdAt ?? '';
    p.accountName  = p.accountName ?? '';
    p.accountNumber = p.accountNumber ?? '';
    p.paymentMethod = p.paymentMethod ?? 'Bank Transfer';
    p.remainingBalance = p.remainingBalance ?? 0;
    p.boatImage    = p.boatImage ?? './images/boat2.jpg';
    const bankInfo = companyBanks[p.bankName];
    p.companyAccountName = bankInfo?.accountName || '';
    p.companyAccountNumber = bankInfo?.accountNumber || '';
    return p;
}

async function loadPayments() {
    const { data } = await handleDbError(
        supabase.from("dashboard_payments").select("*").order("createdAt", { ascending: false }),
        "Load payments"
    ) || {};
    payments = (data || []).map(normalizePayment);

    const orderIds = [...new Set(payments.map(p => p.orderId).filter(Boolean))];
    let orderMap = {};
    if (orderIds.length > 0) {
        const { data: orders } = await handleDbError(
            supabase.from("boat_orders").select("orderId, remainingBalance, boatPrice, paymentMethod").in("orderId", orderIds),
            "Load orders for remaining balance"
        ) || {};
        if (orders) orders.forEach(o => { orderMap[o.orderId] = o; });
    }

    payments.forEach(p => {
        const order = orderMap[p.orderId];
        if (order) {
            p.remainingBalance = Number(order.remainingBalance) || 0;
        }
    });

    let totalAmount = 0, approvedCount = 0, pendingCount = 0;

    const html = payments.map((payment, index) => {
        const status = getPaymentStatus(payment);
        const numericAmount = parseAmount(payment.amountPaid);
        totalAmount += numericAmount;
        if (status === "Approved") approvedCount++;
        else if (status === "Pending") pendingCount++;

        const fmtAmount = fmt(payment.amountPaid);
        const fmtRemaining = fmt(payment.remainingBalance);
        const boatName = payment.boatName || 'Boat';
        const boatSrc = escapeHtml(window.boatImageFor(payment));
        const proofRaw = getProofImage(payment);
        const proofSrc = proofRaw ? escapeHtml(proofRaw) : '';

        return `
        <div class="payment-card">
            <div class="payment-left">
                <div class="payment-header">
                    <div class="boat-info">
                        <img src="${boatSrc}" class="boat-image" alt="${escapeHtml(boatName)} boat photo" onerror="boatImageOnError(this)">
                        <div>
                            <h2>${escapeHtml(boatName)}</h2>
                            <p>Customer: ${escapeHtml(payment.customerName || 'Unknown')}</p>
                        </div>
                    </div>
                    <span class="status ${status.toLowerCase()}">${status}</span>
                </div>
                <div class="bank-section">
                    <h3>Customer Account Information</h3>
                    <div class="bank-grid">
                        <div class="bank-box"><span>Bank Used</span><strong>${payment.bankName || 'N/A'}</strong></div>
                        <div class="bank-box"><span>Company Account Name</span><strong>${payment.companyAccountName || 'N/A'}</strong></div>
                        <div class="bank-box"><span>Company Account Number</span><strong>${payment.companyAccountNumber || 'N/A'}</strong></div>
                    </div>
                </div>
                <div class="details-grid">
                    <div class="detail-box"><h4>Payment Phase</h4><p>${payment.paymentPhase || 'N/A'}</p></div>
                    <div class="detail-box"><h4>Payment Method</h4><p>${payment.paymentMethod}</p></div>
                    <div class="detail-box"><h4>Amount Paid</h4><p>${fmtAmount}</p></div>
                    <div class="detail-box"><h4>Remaining Balance</h4><p>${fmtRemaining}</p></div>
                    <div class="detail-box"><h4>Reference Number</h4><p>${payment.referenceNumber || 'N/A'}</p></div>
                    <div class="detail-box"><h4>Submitted Date</h4><p>${payment.submittedDate ? new Date(payment.submittedDate).toLocaleString() : 'N/A'}</p></div>
                </div>
                <div class="button-group">
                    ${status === "Pending" ? `
                    <button class="approve-btn" data-index="${index}">Approve Payment</button>
                    <button class="reject-btn" data-index="${index}">Reject Payment</button>
                    ` : `
                    <button class="view-btn" data-index="${index}">View Details</button>
                    `}
                </div>
            </div>
            <div class="payment-right">
                <h3>Uploaded Proof</h3>
                <img src="${proofSrc}" class="proof-image" alt="${escapeHtml(boatName)} payment proof">
                <div class="proof-footer">
                    <span>Uploaded Screenshot</span>
                    <i class="fa-solid fa-image"></i>
                </div>
            </div>
        </div>`;
    }).join('');

    paymentContainer.innerHTML = html || '<div style="padding:40px;text-align:center;color:#94a3b8;">No payments found.</div>';
    if (totalPayments) totalPayments.textContent = fmt(totalAmount);
    if (approvedPayments) approvedPayments.textContent = approvedCount;
    if (pendingPayments) pendingPayments.textContent = pendingCount;
}

async function assignTeamForOrder(orderId) {
    try {
        const { data: { session } } = await supabase.auth.getSession();
        const token = session?.access_token;
        const res = await fetch(API_BASE + "/workers/assign-team/" + orderId, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, msg: data?.error || "Team assignment failed" };
        return { ok: true, count: data?.count || 0, workers: data?.workers || 0, required: data?.required || 0, skipped: data?.skipped || [] };
    } catch (e) {
        console.error("Assign team failed:", e);
        return { ok: false, msg: e?.message || "Team assignment failed" };
    }
}

async function approvePayment(index) {
    if (!confirm('Approve this payment?')) return;
    const payment = payments[index];
    const oldStatus = payment.status;
    payment.status = "Approved";
    payment.paymentStatus = "Approved";

    const result = await handleDbError(
        supabase.from("dashboard_payments").update({ status: "Approved" }).eq("id", payment.id),
        "Approve payment"
    );
    if (result?.error) {
        payment.status = oldStatus;
        payment.paymentStatus = oldStatus;
        return;
    }

    const ordersRes = await supabase.from("boat_orders").select("*").eq("orderId", payment.orderId);
    if (ordersRes.error || !ordersRes.data || ordersRes.data.length === 0) {
        loadPayments();
        return;
    }
    const order = ordersRes.data[0];
    const currentStep = order.paymentStep || 0;
    const cleanPriceVal = parseAmount(order.boatPrice);
    const isFullPayment = (order.paymentMethod || '').toLowerCase() === 'full payment';
    // Full payment settles the whole contract at once — jump straight to step 3
    // (gate 100%) instead of stopping at step 1 (gate 40%).
    const nextStep = isFullPayment ? 3 : currentStep + 1;

    const phaseAmounts = isFullPayment
        ? [cleanPriceVal, 0, 0]
        : [cleanPriceVal * 0.30, cleanPriceVal * 0.40, cleanPriceVal * 0.30];
    let paidSoFar = phaseAmounts.slice(0, nextStep).reduce((a, b) => a + b, 0);

    const newPaymentStep = nextStep;
    const newRemaining = Math.max(0, cleanPriceVal - paidSoFar);
    const paymentHistory = order.paymentHistory || [];
    paymentHistory.push({
        phase: isFullPayment ? "Full Payment" : (payment.phase || ("Phase " + (currentStep + 1))),
        amount: parseAmount(payment.amount),
        date: new Date().toISOString(),
        status: "Approved",
        reference: payment.reference || "",
        bank: payment.bank || ""
    });

    const updateData = {
        paymentStep: newPaymentStep,
        remainingBalance: newRemaining,
        paymentHistory: paymentHistory
    };

    if (currentStep === 0) {
        updateData.progress = 10;
        updateData.orderPhase = 'Boat Construction Started';
    }

    const updateResult = await handleDbError(
        supabase.from("boat_orders").update(updateData).eq("orderId", order.orderId),
        "Update order payment status"
    );
    if (updateResult?.error) {
        console.error("Order update failed but payment was approved");
    }

    if (currentStep === 0) {
        const teamRes = await assignTeamForOrder(order.orderId);
        if (teamRes.ok) {
            const skippedBusy = (teamRes.skipped || []).length;
            if (teamRes.count === 0 && skippedBusy) {
                showToast('Payment approved. No assignments created — ' + skippedBusy + ' specialty(ies) had no available worker. Use Create Team in Boat Progress.', 'warning');
            } else {
                showToast('Payment approved. Build team created (' + (teamRes.workers || 0) + ' of ' + (teamRes.required || 0) + ' required workers).' + (skippedBusy ? ' ' + skippedBusy + ' specialty(ies) short (not enough available workers).' : ''), 'success');
            }
        } else {
            showToast('Payment approved, but team was not created: ' + teamRes.msg + ' Use Create Team in Boat Progress.', 'warning');
        }
    }

    sendEmailNotification({ type: "payment_approved", recipient: payment.customerEmail, data: payment });

    loadPayments();
    showToast('Payment approved successfully!', 'success');
}

async function rejectPayment(index) {
    const payment = payments[index];
    if (!payment) return;

    const reason = prompt('Enter reason for rejecting this payment:');
    if (reason === null) return;
    if (!reason.trim()) { alert('Please provide a reason.'); return; }

    if (!confirm('Reject this payment?')) return;

    const oldStatus = payment.status;
    payment.status = "Rejected";
    payment.paymentStatus = "Rejected";
    const trimmedReason = reason.trim();

    // Try saving with rejectionReason; if the column doesn't exist yet, retry with status only.
    let result = await supabase.from("dashboard_payments").update({
        status: "Rejected",
        rejectionReason: trimmedReason
    }).eq("id", payment.id);

    if (result?.error && /rejectionReason|column/i.test(result.error.message || "")) {
        console.warn("[RejectPayment] rejectionReason column missing, retrying status-only:", result.error.message);
        result = await handleDbError(
            supabase.from("dashboard_payments").update({ status: "Rejected" }).eq("id", payment.id),
            "Reject payment"
        );
    } else if (result?.error) {
        // Surface non-schema errors through the normal handler/toast path.
        result = await handleDbError(Promise.resolve(result), "Reject payment");
    }

    if (result?.error) {
        payment.status = oldStatus;
        payment.paymentStatus = oldStatus;
        return;
    }

    payment.rejectionReason = trimmedReason;
    sendEmailNotification({
        type: "payment_rejected",
        recipient: payment.customerEmail,
        data: { ...payment, rejectionReason: trimmedReason }
    });

    // Also record the rejection for the linked order so the customer gets an
    // in-app notification, and admin/manager are notified too.
    if (payment.orderId) {
        try {
            const { data: { session } } = await supabase.auth.getSession();
            const token = session?.access_token;
            if (token && API_BASE) {
                await fetch(API_BASE + "/notifications/order-status", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
                    body: JSON.stringify({ orderId: payment.orderId, status: "Rejected", reason: trimmedReason, title: "Payment Rejected", type: "rejection" })
                });
            }
        } catch (e) {
            console.error("Order status notification failed:", e);
        }
    }

    loadPayments();
    showToast('Payment rejected. Customer has been notified.', 'info');
}

document.addEventListener('click', (e) => {
    const btn = e.target.closest('.approve-btn, .reject-btn, .view-btn');
    if (!btn) return;
    const index = parseInt(btn.dataset.index);
    if (btn.classList.contains('approve-btn')) {
        approvePayment(index);
    } else if (btn.classList.contains('reject-btn')) {
        rejectPayment(index);
    } else if (btn.classList.contains('view-btn')) {
        const pay = payments[index];
        const modal = document.getElementById('paymentModal');
        const body = document.getElementById('paymentModalBody');
        body.innerHTML = `
        <div class="resp-grid resp-grid--2" style="gap:12px;">
            <div><strong>Customer</strong><p>${escapeHtml(pay.customerName || 'N/A')}</p></div>
            <div><strong>Boat</strong><p>${escapeHtml(pay.boatName || 'N/A')}</p></div>
            <div><strong>Bank</strong><p>${escapeHtml(pay.bankName || 'N/A')}</p></div>
            <div><strong>Amount Paid</strong><p>${fmt(pay.amountPaid)}</p></div>
            <div><strong>Reference</strong><p>${escapeHtml(pay.referenceNumber || 'N/A')}</p></div>
            <div><strong>Date</strong><p>${pay.submittedDate ? new Date(pay.submittedDate).toLocaleString() : 'N/A'}</p></div>
            <div><strong>Status</strong><p><span class="status ${getPaymentStatus(pay).toLowerCase()}">${getPaymentStatus(pay)}</span></p></div>
            ${pay.rejectionReason ? `<div class="full-width"><strong>Rejection Reason</strong><p>${escapeHtml(pay.rejectionReason)}</p></div>` : ''}
        </div>`;
        modal.classList.add('show');
    }
});

const payChannel = supabase.channel("dashpayment-realtime");
payChannel.on("postgres_changes",
    { event: "INSERT", schema: "public", table: "dashboard_payments" },
    (payload) => {
        const p = payload.new;
        payments.unshift(p);
        loadPayments();
        showToast(`New payment: ${p.boatName || "Boat"} — ₱${Number(p.amount || 0).toLocaleString()}`, "success");
        notifySound();
    }
);
payChannel.on("postgres_changes",
    { event: "UPDATE", schema: "public", table: "dashboard_payments" },
    (payload) => {
        const updated = payload.new;
        const idx = payments.findIndex(p => p.id === updated.id);
        if (idx !== -1) payments[idx] = updated;
        else payments.unshift(updated);
        loadPayments();
    }
);
payChannel.subscribe();

ensureWorkerRegistry().then(() => loadPayments());
