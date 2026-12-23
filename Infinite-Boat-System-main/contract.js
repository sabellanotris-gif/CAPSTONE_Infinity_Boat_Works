import { supabase } from "./supabase.js";
import { getBoatSpecs, BOAT_TIMELINE, getBoatMaterials } from "./boatData.js";

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, m => ({ "&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;" }[m]));
}
function money(n) {
  const v = parseFloat(String(n ?? "").replace(/[^0-9.]/g, "")) || 0;
  return "₱" + v.toLocaleString();
}
function num(n) { return parseFloat(String(n ?? "").replace(/[^0-9.]/g, "")) || 0; }
function fmtDateLong(dateStr) {
  if (!dateStr) return "____________________";
  const d = new Date(dateStr + "T00:00:00");
  if (isNaN(d.getTime())) return esc(dateStr);
  const day = d.getDate();
  const j = day % 10, k = day % 100;
  const suffix = (j === 1 && k !== 11) ? "st" : (j === 2 && k !== 12) ? "nd" : (j === 3 && k !== 13) ? "rd" : "th";
  const month = d.toLocaleString("en-US", { month: "long" });
  return day + suffix + " day of " + month + " " + d.getFullYear();
}
function fmtDateShort(dateStr) {
  if (!dateStr) return "—";
  const d = new Date(dateStr + "T00:00:00");
  if (isNaN(d.getTime())) return esc(dateStr);
  return d.toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric" });
}
function fmtDateFromAny(value) {
  if (!value) return "—";
  const raw = String(value).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return fmtDateShort(raw);
  const d = new Date(value);
  if (isNaN(d.getTime())) return esc(String(value));
  return d.toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric" });
}
function parseSchedule(order) {
  if (!order) return null;
  let s = order.contractSchedule;
  if (!s) return null;
  if (typeof s === "string") { try { s = JSON.parse(s); } catch { return null; } }
  return s;
}
function baseBoatName(name) { return String(name || "").replace(/\s*\(Custom\)\s*$/i, "").trim(); }
function hasExteriorCustomization(order) {
  const cfg = order?.customConfig || {};
  if (cfg.boatName) return true;
  if (cfg.flagType && cfg.flagType !== "none") return true;
  if (cfg.color || cfg.hullColorName || cfg.deckColorName || cfg.railColorName) return true;
  if (cfg.length || cfg.width || cfg.beam) return true;
  if (order?.buildType === "custom") return true;
  return false;
}
function getBuildTimeDisplay(order) {
  const name = baseBoatName(order?.boatName);
  let tl = BOAT_TIMELINE[name];
  if (!tl) { const k = Object.keys(BOAT_TIMELINE).find(x => name.toLowerCase().includes(x.toLowerCase().split(" ")[0])); if (k) tl = BOAT_TIMELINE[k]; }
  const base = tl?.totalDuration || (order?.buildTime && !/TBD/i.test(order.buildTime) ? order.buildTime : "8 Months");
  return hasExteriorCustomization(order) ? (base + " + 2 weeks (for customization)") : base;
}
function getSpecs(order) {
  const name = baseBoatName(order?.boatName);
  return getBoatSpecs(name) || {};
}
function getMaterialsText(order) {
  const name = baseBoatName(order?.boatName);
  const mats = getBoatMaterials(name);
  if (Array.isArray(mats) && mats.length) return mats.slice(0, 6).join(", ");
  return "As per approved build materials and specifications";
}
function getCustomizationText(order) {
  if (order?.buildType !== "custom") return "None (Standard Build)";
  const cfg = order.customConfig || {};
  const items = Array.isArray(cfg.items) ? cfg.items : [];
  const parts = [];
  if (items.length) {
    items.forEach(it => parts.push((it.name || "Item") + (it.amount != null ? " (" + money(it.amount) + ")" : "")));
  } else {
    if (cfg.hullColorName) parts.push("Hull Paint: " + cfg.hullColorName);
    if (cfg.deckColorName) parts.push("Deck Color: " + cfg.deckColorName);
    if (cfg.railColorName) parts.push("Rail Color: " + cfg.railColorName);
    if (cfg.boatName) parts.push("Boat Name: " + cfg.boatName);
    if (cfg.flagType && cfg.flagType !== "none") parts.push("Flag: " + (cfg.flagType === "ph" ? "Philippine Flag" : "Custom Upload"));
  }
  return parts.length ? parts.join("; ") : "Custom build as agreed (see order record)";
}
function buildPaymentRows(order) {
  const total = num(order.boatPrice);
  const method = String(order.paymentMethod || "").toLowerCase();
  const isFull = method === "full payment";
  const sched = order.paymentSchedule;
  if (!isFull && sched && Array.isArray(sched.phases) && sched.phases.length) {
    return sched.phases.map(p => {
      const label = p.phase === 1 ? "Initial Payment (30%)" : p.phase === 2 ? "Construction Payment (40%)" : "Final Payment (30%)";
      return [label, money(p.amount), p.dueDate || "TBD"];
    });
  }
  if (isFull) {
    const due = parseSchedule(order)?.date || "";
    return [["Full Payment (100%)", money(total), due ? fmtDateShort(due) : "Upon agreement / as scheduled"]];
  }
  return [
    ["Initial Payment (30%)", money(Math.round(total * 0.3)), "TBD"],
    ["Construction Payment (40%)", money(Math.round(total * 0.4)), "TBD"],
    ["Final Payment (30%)", money(Math.round(total * 0.3)), "TBD"],
  ];
}
function estimateCompletionDate(startDateStr, buildTimeText) {
  if (!startDateStr) return "To be determined based on project schedule";
  const d = new Date(startDateStr + "T00:00:00");
  if (isNaN(d.getTime())) return "To be determined based on project schedule";
  const text = String(buildTimeText || "").toLowerCase();
  let months = 0;
  const m = text.match(/(\d+(?:\.\d+)?)\s*month/);
  if (m) months = parseFloat(m[1]);
  let weeks = 0;
  const w = text.match(/(\d+(?:\.\d+)?)\s*week/);
  if (w) weeks = parseFloat(w[1]);
  if (!months && !weeks) months = 8;
  const totalDays = Math.round(months * 30.4375 + weeks * 7);
  d.setDate(d.getDate() + totalDays);
  return d.toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric" }) + " (estimated)";
}
function statusLabel(status) {
  const s = String(status || "Pending").toLowerCase();
  if (s === "approved") return "Approved";
  if (s === "active") return "Active";
  if (s === "cancelled" || s === "canceled") return "Cancelled";
  return "Pending";
}

function renderContract(order) {
  const sched = parseSchedule(order) || {};
  const preparedDate = order.createdAt ? String(order.createdAt).slice(0, 10) : (sched.date || "");
  const signingDate = sched.date || "";
  const startDate = signingDate || (order.createdAt ? String(order.createdAt).slice(0, 10) : "");
  const clientName = order.customerName || "____________________";
  const clientAddr = order.customerAddress || "____________________";
  const clientContact = order.customerPhone || order.customerEmail || "—";
  const boatModel = baseBoatName(order.boatName) || "____________________";
  const specs = getSpecs(order);
  const buildTime = getBuildTimeDisplay(order);
  const estCompletion = estimateCompletionDate(startDate, buildTime);
  const clientSig = order.signature || sched.signature || "";
  const adminSig = order.adminSignature || "";
  const contractStatus = statusLabel(order.contractStatus);
  const paymentRows = buildPaymentRows(order);
  const total = money(order.boatPrice);

  const contractNo = "IBW-CN-" + String(order.orderId || "0").padStart(5, "0");
  document.getElementById("contractNo").textContent = "CONTRACT NO. " + (order.orderId ? contractNo : "—");
  const badge = document.getElementById("statusBadge");
  badge.textContent = contractStatus;
  badge.className = "status " + (contractStatus === "Approved" || contractStatus === "Active" ? "status-approved" : "status-pending");

  const cfg = order.customConfig || {};
  const lengthVal = (cfg.length ? String(cfg.length) + " m" : "") || specs.length || "As per selected model";
  const widthVal = (cfg.beam ? String(cfg.beam) + " m" : (cfg.width ? String(cfg.width) + " m" : "")) || specs.width || "As per selected model";
  const specRows = [
    ["Boat Model", boatModel],
    ["Boat Length", lengthVal],
    ["Boat Width", widthVal],
    ["Passenger Capacity", specs.passengerCapacity || "As per selected model"],
    ["Engine Specifications", specs.enginePower || "As per selected model"],
    ["Selected Materials", getMaterialsText(order)],
    ["Exterior Customizations", getCustomizationText(order)],
  ];

  document.getElementById("contractBody").innerHTML = `
    <div class="meta-block">
      <div><span class="meta-label">Contract No.:</span> <strong>${esc(contractNo)}</strong></div>
      <div><span class="meta-label">Order ID:</span> <strong>${esc(String(order.orderId || "—"))}</strong></div>
      <div><span class="meta-label">Date Prepared:</span> <strong>${esc(fmtDateFromAny(preparedDate))}</strong></div>
      <div><span class="meta-label">Contract Signing Date/Time:</span> <strong>${esc(signingDate ? fmtDateShort(signingDate) : "To be scheduled")}${sched.time ? `, ${esc(sched.time)}` : ""}</strong></div>
      <div><span class="meta-label">Signing Location:</span> <strong>${esc(sched.location || "To be agreed")}</strong></div>
    </div>

    <p class="lead">This Boat Construction Agreement is made and entered into by and between:</p>
    <p class="lead"><strong>INFINITY BOAT WORKS</strong>, hereinafter referred to as the "COMPANY", and <strong>${esc(clientName)}</strong>, hereinafter referred to as the "CLIENT".</p>
    <p class="lead">The parties agree to meet for the contract signing on <strong>${esc(signingDate ? fmtDateShort(signingDate) : "____________________")}</strong>${sched.time ? ` at <strong>${esc(sched.time)}</strong>` : ""}${sched.location ? `, at <strong>${esc(sched.location)}</strong>` : ""}, to review and sign this agreement.</p>
    <p class="lead">Both parties agree to the following terms and conditions:</p>

    <div class="article">
      <h3>Article I. Subject of the Agreement</h3>
      <p>The COMPANY agrees to construct and deliver the boat ordered by the CLIENT according to the approved boat specifications, design, and customization requirements.</p>
      <p>The construction shall follow the specifications and conditions mutually agreed upon by both parties.</p>
    </div>

    <div class="article">
      <h3>Article II. Boat Specifications and Customization</h3>
      <p>The boat shall be constructed based on the following approved specifications:</p>
      <ul class="spec-list">
        ${specRows.map(([k, v]) => `<li><strong>${esc(k)}:</strong> ${esc(v)}</li>`).join("")}
      </ul>
      <p>All approved customization selections, including their corresponding costs, shall be documented and attached to this agreement.</p>
      <p>Any additional customization or modification requested after approval shall be subject to technical evaluation, additional charges, and possible adjustments to the construction schedule.</p>
    </div>

    <div class="article">
      <h3>Article III. Contract Price and Payment Terms</h3>
      <p>The total contract price shall be <strong>${esc(total)}</strong>, inclusive of the approved boat specifications and customization requirements.</p>
      <p>Payment shall follow the agreed payment schedule:</p>
      <table>
        <thead><tr><th>Payment Milestone</th><th>Amount</th><th>Due Date</th></tr></thead>
        <tbody>
          ${paymentRows.map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join("")}
        </tbody>
      </table>
      <p>All payments must be submitted through the approved payment channels and are subject to verification by the COMPANY.</p>
      <p>The CLIENT shall receive payment confirmation and corresponding receipts after successful verification.</p>
      <p>Failure to settle payments within the agreed payment period may result in construction delays or other actions in accordance with the agreed payment terms.</p>
    </div>

    <div class="article">
      <h3>Article IV. Construction Period and Project Schedule</h3>
      <p>The estimated construction period shall be <strong>${esc(buildTime)}</strong>, beginning on <strong>${esc(signingDate ? fmtDateShort(signingDate) : "upon contract signing and initial payment")}</strong> and expected to be completed on <strong>${esc(estCompletion)}</strong>.</p>
      <p>The construction schedule shall include the following phases:</p>
      <ol>
        <li>Design and Engineering</li>
        <li>Material Preparation and Procurement</li>
        <li>Hull Fabrication and Assembly</li>
        <li>Installation of Engines and Equipment</li>
        <li>Finishing and Quality Inspection</li>
        <li>Sea Trial and Final Delivery</li>
      </ol>
      <p>The CLIENT shall be informed of significant changes to the construction schedule.</p>
      <p>Delays caused by circumstances beyond the reasonable control of the COMPANY shall be communicated to the CLIENT, together with the necessary schedule adjustments.</p>
    </div>

    <div class="article">
      <h3>Article V. Responsibilities of the Parties</h3>
      <p><strong>A. Responsibilities of the CLIENT</strong></p>
      <p>The CLIENT agrees to:</p>
      <ol>
        <li>Provide accurate personal and project information.</li>
        <li>Review and approve the final boat specifications and customization selections.</li>
        <li>Attend the scheduled contract signing.</li>
        <li>Complete payments according to the agreed payment schedule.</li>
        <li>Cooperate with the COMPANY regarding project requirements and necessary approvals.</li>
      </ol>
      <p><strong>B. Responsibilities of the COMPANY</strong></p>
      <p>The COMPANY agrees to:</p>
      <ol>
        <li>Construct the boat according to the approved specifications.</li>
        <li>Provide project progress updates.</li>
        <li>Inform the CLIENT of significant construction delays or changes.</li>
        <li>Conduct appropriate quality inspections.</li>
        <li>Coordinate the final inspection and delivery of the completed boat.</li>
      </ol>
    </div>

    <div class="article">
      <h3>Article VI. Inspection and Quality Assurance</h3>
      <p>The COMPANY shall conduct inspections during the construction process to ensure that the boat meets the approved specifications and applicable quality requirements.</p>
      <p>The CLIENT may request updates regarding the construction progress and available inspection documentation.</p>
      <p>Before final delivery, the completed boat shall undergo the necessary inspection and testing procedures.</p>
      <p>Any identified defects or discrepancies shall be documented and addressed according to the agreed corrective procedures.</p>
    </div>

    <div class="article">
      <h3>Article VII. Cancellation and Termination</h3>
      <p>The CLIENT may submit a cancellation request through the approved communication or system channels.</p>
      <p>All cancellation requests shall be subject to review and approval by the COMPANY.</p>
      <p>Cancellation charges, if applicable, shall be determined based on the agreed cancellation provisions, including:</p>
      <ol>
        <li>Completed construction work.</li>
        <li>Materials already purchased or consumed.</li>
        <li>Approved customization expenses.</li>
        <li>Other documented costs incurred by the COMPANY.</li>
      </ol>
      <p>Any applicable deductions and refundable amounts shall be properly documented and communicated to the CLIENT.</p>
      <p>The COMPANY reserves the right to terminate the agreement in accordance with the agreed contractual provisions and applicable laws.</p>
    </div>

    <div class="article">
      <h3>Article VIII. Delivery and Acceptance</h3>
      <p>Upon completion of construction, the COMPANY shall coordinate the delivery schedule with the CLIENT.</p>
      <p>Before acceptance, the CLIENT shall have the opportunity to inspect the completed boat and verify whether it conforms to the approved specifications.</p>
      <p>Any concerns or discrepancies identified during inspection shall be documented and addressed before final acceptance, subject to the agreed procedures.</p>
      <p>The CLIENT shall acknowledge receipt of the completed boat through the appropriate delivery and acceptance documentation.</p>
    </div>

    <div class="article">
      <h3>Article IX. Warranty and After-Sales Support</h3>
      <p>The COMPANY shall provide warranty coverage based on its officially approved warranty policy.</p>
      <p>The warranty shall specify:</p>
      <ul>
        <li>Warranty coverage and duration.</li>
        <li>Covered components and defects.</li>
        <li>Exclusions and limitations.</li>
        <li>Procedures for submitting warranty claims.</li>
        <li>Responsibilities of the COMPANY and CLIENT.</li>
      </ul>
      <p>The applicable warranty terms shall be provided to the CLIENT before final acceptance of the boat.</p>
    </div>

    <div class="article">
      <h3>Article X. Changes and Amendments</h3>
      <p>Any changes to the approved boat specifications, materials, customization, or construction requirements must be submitted for evaluation by the COMPANY.</p>
      <p>Approved changes may result in adjustments to:</p>
      <ul>
        <li>Total contract price.</li>
        <li>Construction duration.</li>
        <li>Material requirements.</li>
        <li>Project schedule.</li>
      </ul>
      <p>All approved amendments shall be documented and acknowledged by both parties.</p>
    </div>

    <div class="article">
      <h3>Article XI. Dispute Resolution and Governing Law</h3>
      <p>Both parties agree to resolve any disagreements arising from this agreement through good-faith communication and mutual discussion.</p>
      <p>If the matter cannot be resolved amicably, the parties may pursue the appropriate remedies under applicable laws of the Republic of the Philippines.</p>
    </div>

    <div class="article">
      <h3>Article XII. Acceptance and Signatures</h3>
      <p>By signing below, both parties acknowledge that they have read, understood, and voluntarily agreed to the terms and conditions stated in this Boat Construction Agreement.</p>
      <p>Both parties shall receive a copy of the signed agreement for their records.</p>

      <div class="sig-grid">
        <div class="sig-box">
          <div class="label">CLIENT</div>
          <div class="sig-field"><span class="sig-field-label">Printed Name:</span> <span class="sig-field-value">${esc(clientName)}</span></div>
          <div class="sig-field"><span class="sig-field-label">Signature:</span> <span class="sig-field-value sig-script">${clientSig ? esc(clientSig) : "______________________________"}</span></div>
          <div class="sig-field"><span class="sig-field-label">Date:</span> <span class="sig-field-value">${esc(clientSig ? fmtDateShort(signingDate || preparedDate) : "__________________________________")}</span></div>
        </div>
        <div class="sig-box">
          <div class="label">COMPANY REPRESENTATIVE</div>
          <div class="sig-field"><span class="sig-field-label">Printed Name:</span> <span class="sig-field-value">${esc(adminSig || "__________________________")}</span></div>
          <div class="sig-field"><span class="sig-field-label">Position:</span> <span class="sig-field-value">Authorized Representative</span></div>
          <div class="sig-field"><span class="sig-field-label">Signature:</span> <span class="sig-field-value sig-script">${adminSig ? esc(adminSig) : "______________________________"}</span></div>
          <div class="sig-field"><span class="sig-field-label">Date:</span> <span class="sig-field-value">${esc(adminSig ? fmtDateShort(signingDate || preparedDate) : "__________________________________")}</span></div>
        </div>
      </div>

      <p style="margin-top:18px;"><strong>CONTRACT STATUS:</strong> ${esc(contractStatus)}</p>
      <p class="note"><em>This agreement shall become effective upon completion of the required signatures and approvals, subject to applicable legal requirements.</em></p>
      <p class="note" style="margin-top:8px;">Client contact (for record): ${esc(clientContact)} | Address: ${esc(clientAddr)}</p>
    </div>
  `;
}

async function getViewerRole(userId) {
  try {
    const { data } = await supabase.from("profiles").select("role").eq("id", userId).maybeSingle();
    return data?.role || null;
  } catch (e) {
    return null;
  }
}

function renderAdminSignPanel(order, session, base) {
  const panel = document.getElementById("adminSignPanel");
  if (!panel) return;
  const status = String(order.contractStatus || "Pending");
  if (status === "Approved") { panel.style.display = "none"; panel.innerHTML = ""; return; }

  const existing = String(order.adminSignature || "").trim();
  panel.style.display = "block";
  panel.innerHTML = `
    <div style="background:#fff;border:1px solid #dbe3ee;border-radius:14px;padding:18px 20px;box-shadow:0 4px 18px rgba(15,23,42,.06);font-family:Arial,sans-serif;">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div>
          <h3 style="margin:0;font-size:16px;color:#1e3a5f;">Admin Contract Signature</h3>
          <p style="margin:6px 0 0;font-size:13px;color:#64748b;line-height:1.6;">Sign here as the company representative. After signing, the contract will be marked as approved and the signed contract will be generated for this order.</p>
        </div>
        <span style="background:#fef3c7;color:#92400e;padding:6px 10px;border-radius:999px;font-size:12px;font-weight:700;">Pending admin signature</span>
      </div>
      <div style="margin-top:14px;display:grid;grid-template-columns:1fr auto;gap:10px;align-items:end;">
        <label style="display:block;font-size:13px;color:#334155;font-weight:600;">
          Company Representative Full Name (Signature)
          <input id="adminSignatureInput" type="text" value="${esc(existing)}" placeholder="Enter full name" style="margin-top:6px;width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid #cbd5e1;border-radius:10px;font-size:14px;">
        </label>
        <button id="adminSignBtn" style="padding:12px 18px;border:none;border-radius:10px;background:#1e3a5f;color:#fff;font-size:14px;font-weight:700;cursor:pointer;white-space:nowrap;">
          <i class="fa-solid fa-signature"></i> Sign & Approve Contract
        </button>
      </div>
      <p id="adminSignMsg" style="margin:10px 0 0;font-size:12px;color:#64748b;"></p>
    </div>`;

  const btn = document.getElementById("adminSignBtn");
  const input = document.getElementById("adminSignatureInput");
  const msg = document.getElementById("adminSignMsg");
  btn?.addEventListener("click", async () => {
    const name = String(input?.value || "").trim();
    if (name.length < 2) {
      msg.textContent = "Please enter the company representative full name.";
      msg.style.color = "#b91c1c";
      return;
    }
    if (!confirm("Sign and approve this contract as " + name + "?")) return;
    btn.disabled = true;
    btn.textContent = "Saving...";
    msg.textContent = "";
    try {
      let updated = null;
      let serverError = null;
      try {
        const res = await fetch(base + "/orders/" + encodeURIComponent(order.orderId) + "/contract-approve", {
          method: "PUT",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
          body: JSON.stringify({ adminSignature: name })
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          serverError = body.error || "Failed to sign contract";
        } else {
          updated = body && body.orderId ? body : null;
        }
      } catch (fetchErr) {
        // Server unreachable (common on static/local preview) — fall back to direct Supabase update.
        serverError = null;
      }

      if (!updated) {
        if (serverError) throw new Error(serverError);
        const { data: row, error } = await supabase
          .from("boat_orders")
          .update({ adminSignature: name, contractStatus: "Approved", updatedAt: new Date().toISOString() })
          .eq("orderId", order.orderId)
          .select()
          .maybeSingle();
        if (error) throw new Error(error.message || "Failed to save contract signature");
        updated = row || { ...order, adminSignature: name, contractStatus: "Approved" };
      }

      msg.textContent = "Contract signed and approved.";
      msg.style.color = "#166534";
      order.adminSignature = updated.adminSignature || name;
      order.contractStatus = updated.contractStatus || "Approved";
      renderContract(order);
      renderAdminSignPanel(order, session, base);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      msg.textContent = e.message || "Failed to sign contract.";
      msg.style.color = "#b91c1c";
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-signature"></i> Sign & Approve Contract';
    }
  });
}


function renderCustomerAddressPanel(order, session) {
  const panel = document.getElementById("adminSignPanel");
  if (!panel) return;
  const addr = String(order.customerAddress || "").trim();
  const sig = String(order.signature || (parseSchedule(order) || {}).signature || "").trim();
  const contractApproved = String(order.contractStatus || "") === "Approved";
  // Show when customer still needs to fill address/sign (and contract not already approved)
  if ((addr && sig) || contractApproved) { panel.style.display = "none"; panel.innerHTML = ""; return; }

  panel.style.display = "block";
  panel.innerHTML = `
    <div style="background:#fff;border:1px solid #dbe3ee;border-radius:14px;padding:18px 20px;box-shadow:0 4px 18px rgba(15,23,42,.06);font-family:Arial,sans-serif;">
      <h3 style="margin:0;font-size:16px;color:#1e3a5f;">Complete & Sign Contract</h3>
      <p style="margin:6px 0 0;font-size:13px;color:#64748b;line-height:1.6;">Fill in your details and sign below. This will be saved to your contract for admin review.</p>
      <div style="margin-top:14px;display:grid;grid-template-columns:1fr;gap:12px;">
        <label style="display:block;font-size:13px;color:#334155;font-weight:600;">
          Complete Address
          <input id="customerAddressInput" type="text" value="${esc(addr)}" placeholder="e.g. Purok 2, Brgy. Example, Municipality, Province" style="margin-top:6px;width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid #cbd5e1;border-radius:10px;font-size:14px;">
        </label>
        <label style="display:block;font-size:13px;color:#334155;font-weight:600;">
          Digital Signature (Type your full name)
          <input id="customerSignatureInput" type="text" value="${esc(sig)}" placeholder="Type your full legal name" style="margin-top:6px;width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid #cbd5e1;border-radius:10px;font-size:14px;">
        </label>
        <div>
          <button id="saveCustomerAddressBtn" style="padding:12px 18px;border:none;border-radius:10px;background:#1e3a5f;color:#fff;font-size:14px;font-weight:700;cursor:pointer;white-space:nowrap;">
            Save & Sign Contract
          </button>
        </div>
      </div>
      <p id="customerAddressMsg" style="margin:10px 0 0;font-size:12px;color:#64748b;"></p>
    </div>`;

  const btn = document.getElementById("saveCustomerAddressBtn");
  const addrInput = document.getElementById("customerAddressInput");
  const sigInput = document.getElementById("customerSignatureInput");
  const msg = document.getElementById("customerAddressMsg");
  btn?.addEventListener("click", async () => {
    const address = String(addrInput?.value || "").trim();
    const signature = String(sigInput?.value || "").trim();
    if (address.length < 5) {
      msg.textContent = "Please enter a complete address.";
      msg.style.color = "#b91c1c";
      return;
    }
    if (signature.length < 2) {
      msg.textContent = "Please type your full name as signature.";
      msg.style.color = "#b91c1c";
      return;
    }
    btn.disabled = true;
    btn.textContent = "Saving...";
    msg.textContent = "";
    try {
      const update = { customerAddress: address, signature: signature, updatedAt: new Date().toISOString() };
      // also keep signature inside contractSchedule JSON if it exists
      const sched = parseSchedule(order);
      if (sched && typeof sched === 'object') {
        update.contractSchedule = { ...sched, signature };
      }
      const { data: row, error } = await supabase
        .from("boat_orders")
        .update(update)
        .eq("orderId", order.orderId)
        .select()
        .maybeSingle();
      if (error) throw error;
      order.customerAddress = (row && row.customerAddress) || address;
      order.signature = (row && row.signature) || signature;
      if (row && row.contractSchedule) order.contractSchedule = row.contractSchedule;
      else if (update.contractSchedule) order.contractSchedule = update.contractSchedule;
      renderContract(order);
      renderCustomerAddressPanel(order, session);
      msg.textContent = "Saved. Your contract details have been submitted for admin review.";
      msg.style.color = "#166534";
    } catch (e) {
      msg.textContent = e.message || "Failed to save contract details.";
      msg.style.color = "#b91c1c";
      btn.disabled = false;
      btn.textContent = "Save & Sign Contract";
    }
  });
}
async function main() {
  const params = new URLSearchParams(window.location.search);
  const orderId = params.get("orderId");
  if (!orderId) { document.getElementById("contractBody").innerHTML = "<p style=\"font-family:Arial;color:#b91c1c;\">Missing orderId.</p>"; return; }
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) { document.getElementById("contractBody").innerHTML = "<p style=\"font-family:Arial;color:#b91c1c;\">Please log in to view this contract.</p>"; return; }

  const base = (await import("./supabase.js")).API_BASE || "";
  const role = await getViewerRole(session.user.id);

  // Prefer server endpoint (enforces ownership/admin). Fall back to direct supabase.
  let data = null;
  try {
    const token = session.access_token;
    const res = await fetch(base + "/orders/" + encodeURIComponent(orderId), { headers: { Authorization: "Bearer " + token } });
    if (res.ok) data = await res.json();
  } catch (e) { /* fallback below */ }
  if (!data) {
    const { data: row, error } = await supabase.from("boat_orders").select("*").eq("orderId", orderId).maybeSingle();
    if (error || !row) { document.getElementById("contractBody").innerHTML = "<p style=\"font-family:Arial;color:#b91c1c;\">Contract/order not found or access denied.</p>"; return; }
    data = row;
  }
  renderContract(data);
  if (role === "admin") {
    renderAdminSignPanel(data, session, base);
  } else {
    renderCustomerAddressPanel(data, session);
  }
}
main().catch(err => { console.error(err); document.getElementById("contractBody").innerHTML = "<p style=\"font-family:Arial;color:#b91c1c;\">Failed to load contract.</p>"; });
