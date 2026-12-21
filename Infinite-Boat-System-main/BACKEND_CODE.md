# Backend Code Reference

Modules: **Login**, **3D Customization**, **Progress Milestone**, **Proof of Payment**, **Analytics**

> Stack: Node.js + Express 5, Supabase (Postgres + Auth + Storage), Multer, Nodemailer/Brevo.
> Main backend file: `server.js` (single Express entry point, run with `npm start` / `node server.js`).

---

## 0. Shared Backend Setup

### Server bootstrap (`server.js`)

```js
require("dotenv").config();
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const multer = require("multer");
const nodemailer = require("nodemailer");
const { createClient } = require("@supabase/supabase-js");

const app = express();
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "10mb" }));

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
const supabase = createClient(supabaseUrl, supabaseAnonKey);

const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const supabaseServiceRole = createClient(supabaseUrl, SERVICE_ROLE_KEY);

// Service-role client bypasses RLS for admin/server-owned writes.
const adminDb = supabaseServiceRole || supabase;
```

### File upload storage (Multer)

```js
const UPLOAD_DIR = path.join(__dirname, "uploads");
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + "-" + file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_"));
  },
});

const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });
app.use("/uploads", express.static(path.join(__dirname, "uploads")));
```

### Auth middleware — validates the Supabase JWT on every protected route

```js
async function authenticate(req, res, next) {
  const token = req.headers.authorization?.replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Missing authorization token" });

  const { data: { user }, error } = await adminDb.auth.getUser(token);
  if (error || !user) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }

  // Profile is read with the service-role client so RLS never blocks role checks.
  let profile = null;
  try {
    const { data } = await adminDb
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle();
    profile = data || null;
  } catch (e) {
    console.warn("[AUTH] Profile fetch failed (non-fatal):", e?.message || e);
  }

  req.user = user;
  req.profile = profile;
  next();
}

async function requireAdmin(req, res, next) {
  const isAdmin =
    req.profile?.role === "admin" || req.user?.user_metadata?.role === "admin";
  if (!isAdmin) return res.status(403).json({ error: "Admin access required" });
  next();
}

async function requireAdminOrManager(req, res, next) {
  const role = req.profile?.role || req.user?.user_metadata?.role;
  if (role !== "admin" && role !== "manager") {
    return res.status(403).json({ error: "Admin or Project Manager access required" });
  }
  next();
}

function isAdminOrManager(req) {
  const role = req.profile?.role || req.user?.user_metadata?.role;
  return role === "admin" || role === "manager";
}
```

### Database tables used by these modules

| Table | Purpose |
|---|---|
| `profiles` | User profile + `role` (`admin`, `manager`, `worker`, `customer`) |
| `boat_orders` | Order, 3D config, milestones, progress, payment step/history, delivery |
| `dashboard_payments` | Proof-of-payment submissions (amount, bank, reference, `proofImage`, status) |
| `project_workers` | Worker phase assignments |
| `notifications` | In-app notifications |

---

## 1. Login

Login itself is performed **client-side by Supabase Auth**, then the server validates the
returned access token on every request.

### Client login call (`login.js`)

```js
const { data, error } = await supabase.auth.signInWithPassword({
  email: emailInput.value.trim().toLowerCase(),
  password: passwordInput.value,
});

if (error) {
  showError(error.message);
  return;
}

// Token is stored by the Supabase client and sent as:
// Authorization: Bearer <access_token>
const res = await fetch(`${API_BASE}/api/auth/me`, {
  method: "POST",
  headers: { Authorization: `Bearer ${data.session.access_token}` },
});
const { user, profile } = await res.json();
```

### Backend endpoints

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| POST | `/api/auth/me` | Auth | Return current user + profile/role |
| POST | `/api/auth/register` | Public | Create account (Supabase Admin API) + email verification |
| GET | `/api/auth/verify-email` | Public | Confirm email via token |
| POST | `/api/auth/resend-verification` | Public | Resend verification email |
| GET | `/api/auth/worker-status` | Auth | Worker approval status |

### Current user + role (`server.js`)

```js
app.post("/api/auth/me", authenticate, (req, res) => {
  res.json({ user: req.user, profile: req.profile });
});
```

### Registration (core logic)

```js
app.post("/api/auth/register", async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const fullname = String(req.body?.fullname || "").trim();
    let phone = String(req.body?.phone || "").replace(/\D/g, "");

    // Normalize PH numbers to 09XXXXXXXXX
    if (phone.length === 12 && phone.startsWith("63")) phone = "0" + phone.slice(2);
    else if (phone.length === 10 && phone.startsWith("9")) phone = "0" + phone;

    const emailPattern = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
    const phonePattern = /^09\d{9}$/;

    if (!email || !password || !fullname)
      return res.status(400).json({ error: "Missing required fields: email, password, fullname" });
    if (email.length > 254 || email.includes("..") || !emailPattern.test(email))
      return res.status(400).json({ error: "Please enter a valid email address." });
    if (!phonePattern.test(phone))
      return res.status(400).json({ error: "Please enter a valid 11-digit PH mobile number." });
    if (password.length < 8)
      return res.status(400).json({ error: "Password must be at least 8 characters" });
    if (!supabaseServiceRole)
      return res.status(500).json({ error: "Server not configured for registration." });

    const verificationToken = crypto.randomBytes(32).toString("hex");

    const { data: userData, error: userError } =
      await supabaseServiceRole.auth.admin.createUser({
        email,
        password,
        email_confirm: false,
        user_metadata: { name: fullname, verification_token: verificationToken },
      });

    if (userError) {
      if (isEmailExistsError(userError))
        return res.status(409).json({ error: "Email already registered." });
      return res.status(500).json({ error: userError.message });
    }

    await supabaseServiceRole.from("profiles").upsert(
      { id: userData.user.id, email, name: fullname, phone: phone || "" },
      { onConflict: "id" }
    );

    // ... generate verification link + send email (see server.js) ...

    res.status(201).json({ success: true, message: "Registration successful!" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
```

### Email verification

```js
app.get("/api/auth/verify-email", async (req, res) => {
  const { token, uid } = req.query;
  if (!token || !uid) return res.status(400).send("Invalid verification link");

  const { data: userData } = await supabaseServiceRole.auth.admin.getUserById(uid);
  const storedToken = userData?.user?.user_metadata?.verification_token;

  if (!storedToken || storedToken !== token)
    return res.status(400).send("Invalid or expired token");

  await supabaseServiceRole.auth.admin.updateUserById(uid, {
    email_confirm: true,
    user_metadata: { ...userData.user.user_metadata, verification_token: null },
  });

  res.send(`
    <html>
      <head><meta http-equiv="refresh" content="5;url=${getPublicBaseUrl(req)}/login.html"></head>
      <body style="font-family:Arial;text-align:center;padding:40px">
        <h2 style="color:#22c55e;">Email Verified!</h2>
        <p>You will be redirected to login in 5 seconds.</p>
      </body>
    </html>`);
});
```

---

## 2. 3D Customization

The 3D scene is rendered **client-side** (`boatViewer.js`, `boat3d.js`, `boatcust.js` — Three.js),
while the backend supplies boat specs and persists the customer's chosen configuration.

### Backend endpoints

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| GET | `/api/boat-data/:boatName` | Public | Specs + milestone presets for a boat model |
| POST | `/api/orders` | Auth | Save a custom/stock order incl. `customConfig` |
| PUT | `/api/orders/:orderId` | Auth (owner) | Update design while revising |
| POST | `/api/upload` | Admin/Manager | Upload design/3D reference images |

### Boat specs/milestones (`server.js`)

```js
app.get("/api/boat-data/:boatName", async (req, res) => {
  try {
    const boatData = await import("./boatData.js");
    const name = req.params.boatName;
    const specs = boatData.getBoatSpecs?.(name) || boatData.BOAT_SPECS?.[name] || null;
    const milestones = boatData.BOAT_MILESTONES?.[name] || null;
    res.json({ boatName: name, specs, milestones });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
```

### Allowed customer order fields (includes 3D config)

```js
const CUSTOMER_ORDER_FIELDS = [
  "orderId", "boatName", "boatImage", "boatPrice", "buildTime", "downpayment",
  "paymentMethod", "customerName", "customerEmail", "customerPhone",
  "customerAddress", "validId", "notes", "buildType", "ackResponses",
  "ackComments", "contractSchedule", "customConfig", "guidelineResponses",
  "guidelineComments", "signature",
  "cancelReason", "cancelSignature", "cancelMaterials", "previousStatus",
  "cancelRequestedAt", "ratingInfo",
];

function pickCustomerOrderFields(body) {
  const out = {};
  for (const key of CUSTOMER_ORDER_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) out[key] = body[key];
  }
  return out;
}
```

### Create order (custom design saved)

```js
app.post("/api/orders", authenticate, async (req, res) => {
  try {
    const trusted = isAdminOrManager(req);
    // Customers can only send the safe whitelist; server owns privileged fields.
    const body = trusted ? { ...req.body } : pickCustomerOrderFields(req.body);
    body.userId = req.user.id;

    if (!body.orderId || !body.boatName) {
      return res.status(400).json({ error: "Missing required fields: orderId, boatName" });
    }

    if (!trusted) {
      body.status = ["Pending", "Pending Signing", "Under Review"].includes(body.status)
        ? body.status : "Pending";
      body.progress = [0, 5].includes(Number(body.progress)) ? Number(body.progress) : 0;
      body.paymentStep = 0;
      body.paymentHistory = [];
      body.milestones = [];
      body.activityLog = [];
      body.progressPhotos = [];
      body.budgetInfo = {};
      body.documents = [];
      body.deliveryInfo = {};
      body.materialsDeducted = false;
      body.projectCompletedDate = null;
    }

    const { data, error } = await supabase.from("boat_orders").insert(body).select();
    if (error) return res.status(500).json({ error: error.message });
    res.status(201).json(data[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
```

### Update design (`PUT /api/orders/:orderId`)

```js
app.put("/api/orders/:orderId", authenticate, async (req, res) => {
  const { orderId } = req.params;
  const updates = req.body;

  const { data: existing } = await supabase
    .from("boat_orders").select("*").eq("orderId", orderId).single();
  if (!existing) return res.status(404).json({ error: "Order not found" });

  const trusted = isAdminOrManager(req);
  if (!trusted && existing.userId !== req.user.id) {
    return res.status(403).json({ error: "Not authorized to update this order" });
  }

  const payload = trusted ? { ...updates } : pickCustomerOrderFields(updates);
  // Payment method is locked after creation for customers.
  if (!trusted) delete payload.paymentMethod;

  const { data, error } = await supabase
    .from("boat_orders")
    .update({ ...payload, updatedAt: new Date().toISOString() })
    .eq("orderId", orderId)
    .select();

  if (error) return res.status(500).json({ error: error.message });
  res.json(data[0]);
});
```

### Design image upload

```js
app.post("/api/upload", authenticate, requireAdminOrManager,
  upload.single("file"), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    if (!ALLOWED_UPLOAD_MIME.has(req.file.mimetype)) {
      fs.unlink(req.file.path, () => {});
      return res.status(415).json({ error: "Unsupported file type" });
    }
    res.json({
      url: "/uploads/" + req.file.filename,
      filename: req.file.originalname,
      size: req.file.size,
    });
  });
```

---

## 3. Progress Milestone

Workflow: worker finishes a phase → notifies admin → admin/manager approves the phase →
server validates milestone order **and** payment gate → updates `progress`, `orderPhase`,
`milestones`, releases workers, and notifies the customer.

### Backend endpoints

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| GET | `/api/worker/my-assignments` | Auth | Worker's phases/tasks |
| PUT | `/api/worker/update-task/:id` | Auth (worker owner) | Mark phase `Completed` |
| POST | `/api/worker/approve-phase` | Admin/Manager | Approve milestone, advance progress |
| GET | `/api/orders` | Auth | Customer sees progress/milestones |
| PUT | `/api/orders/:orderId` | Admin/Manager | Progress photos / activity log / manual milestones |

### Worker marks a phase complete

```js
app.put("/api/worker/update-task/:id", authenticate, async (req, res) => {
  const { id } = req.params;
  const { status, notes } = req.body;

  const { data: assignment } = await adminDb
    .from("project_workers")
    .select("*, workers(userId)")
    .eq("id", id)
    .maybeSingle();
  if (!assignment) return res.status(404).json({ error: "Assignment not found" });

  // Worker must own the assignment (linked account or matching profile name).
  const workerUserId = assignment.workers?.userId;
  let isOwner = workerUserId === req.user.id;
  if (!isOwner) {
    const { data: profile } = await adminDb
      .from("profiles").select("name").eq("id", req.user.id).maybeSingle();
    isOwner = !!profile && profile.name === assignment.name;
  }
  if (!isOwner) return res.status(403).json({ error: "Not authorized to update this task" });

  const updates = { updatedAt: new Date().toISOString() };
  if (status) {
    updates.status = status;
    if (status === "Completed") updates.completedAt = new Date().toISOString();
  }
  if (typeof notes === "string") updates.notes = notes;

  const { data, error } = await adminDb
    .from("project_workers").update(updates).eq("id", id).select();
  if (error) return res.status(500).json({ error: error.message });

  // Notify all admins that the phase is waiting for approval.
  if (status === "Completed") {
    const { data: order } = await adminDb
      .from("boat_orders").select("userId, boatName")
      .eq("orderId", assignment.orderId).maybeSingle();

    const { data: admins } = await adminDb
      .from("profiles").select("id").eq("role", "admin");

    const boatName = order?.boatName || assignment.orderId;
    if (admins?.length) {
      await adminDb.from("notifications").insert(
        admins.map((a) => ({
          userId: a.id,
          title: "Phase Completed — Pending Approval",
          message: `Worker ${assignment.name} completed the ${assignment.phase} phase for ${boatName}.`,
          type: "task_update",
          orderId: assignment.orderId,
        }))
      );
    }
  }

  res.json(data[0]);
});
```

### Admin/Manager approves a milestone (payment-gated)

```js
app.post("/api/worker/approve-phase", authenticate, requireAdminOrManager, async (req, res) => {
  const { orderId, phaseKey } = req.body || {};
  if (!orderId || !phaseKey)
    return res.status(400).json({ error: "orderId and phaseKey are required" });

  const boatData = await import("./boatData.js");

  const { data: order } = await adminDb
    .from("boat_orders").select("*").eq("orderId", orderId).maybeSingle();
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (order.status === "Completed" || order.status === "Cancelled")
    return res.status(400).json({ error: "Order is no longer active" });

  // Build milestones from presets if the order has none yet.
  let milestones = Array.isArray(order.milestones) ? order.milestones : [];
  const presets = boatData.getBoatMilestones?.(order.boatName) || [];
  if (milestones.length === 0) {
    milestones = presets.map((p) => ({
      label: p.label,
      percentage: p.percentage,
      key: p.key,
      completed: Number(order.progress || 0) >= p.percentage,
      completedDate: Number(order.progress || 0) >= p.percentage
        ? new Date().toISOString() : null,
      history: [],
    }));
  }

  const target = milestones.find((m) => m.key === phaseKey);
  if (!target) return res.status(404).json({ error: "Phase not found in this order" });
  if (target.completed)
    return res.status(400).json({ error: "This phase is already approved" });

  // Phases must be approved in order.
  const prev = milestones.filter((m) => m.percentage < target.percentage);
  if (!prev.every((m) => m.completed))
    return res.status(400).json({ error: "Previous phases must be approved first" });

  // Payment gate: 0%, 40%, 75%, 100% of contract value.
  const paymentGate = { 0: 0, 1: 40, 2: 75, 3: 100 };
  let maxProgress = paymentGate[order.paymentStep || 0] || 0;
  if (String(order.paymentMethod || "").toLowerCase() === "full payment"
      && Number(order.remainingBalance || 0) <= 0) {
    maxProgress = 100;
  }
  if (target.percentage > maxProgress) {
    const needed = maxProgress === 0 ? "Downpayment"
      : maxProgress === 40 ? "Mid-Construction Payment" : "Final Payment";
    return res.status(400).json({ error: `Required payment not completed yet. Complete ${needed} first.` });
  }
  if (target.percentage === 100 && Number(order.remainingBalance || 0) > 0)
    return res.status(400).json({ error: "Order must be fully paid before completion." });

  const now = new Date().toISOString();
  target.completed = true;
  target.completedDate = now;

  let status = order.status;
  let orderPhase = order.orderPhase;
  let projectCompletedDate = order.projectCompletedDate || null;

  if (target.percentage === 100) {
    status = "Completed";
    orderPhase = "Completed";
    projectCompletedDate = now;
  } else if (target.percentage >= 70) orderPhase = "Painting & Finishing";
  else if (target.percentage >= 45) orderPhase = "Interior Installation";
  else if (target.percentage >= 25) orderPhase = "Engine Assembly";
  else orderPhase = target.label;

  const activity = Array.isArray(order.activityLog) ? order.activityLog : [];
  const presetsForBoat = boatData.getBoatActivities?.(order.boatName) || {};
  const autoDesc = (presetsForBoat[phaseKey] || [])[0] || `${target.label} approved.`;
  const actorName = req.profile?.name || req.user?.user_metadata?.name || "Admin";

  activity.push({
    title: target.label,
    description: autoDesc,
    date: now,
    personnel: actorName,
    role: "Approved",
  });

  const { data: updated, error: updErr } = await adminDb
    .from("boat_orders")
    .update({
      status,
      progress: target.percentage,
      orderPhase,
      milestones,
      projectCompletedDate,
      activityLog: activity,
    })
    .eq("orderId", orderId)
    .select();
  if (updErr) return res.status(500).json({ error: updErr.message });

  // Release workers assigned to this phase.
  await adminDb.from("project_workers")
    .update({ status: "Completed", completedAt: now })
    .eq("orderId", orderId)
    .eq("phase", phaseKey)
    .eq("status", "Active");

  // Notify the customer.
  if (order.userId) {
    await adminDb.from("notifications").insert({
      userId: order.userId,
      title: target.percentage === 100 ? "Your boat is ready!" : "Progress Update",
      message: `The ${target.label} phase (${order.boatName || orderId}) has been approved. Current progress: ${target.percentage}%.`,
      type: "progress",
      orderId,
    });
  }

  res.json(updated?.[0] || { ...order, status, progress: target.percentage, orderPhase, milestones });
});
```

### Progress photos / activity log

`progressPhotos`, `activityLog`, `milestones`, `progress`, and `orderPhase` are **admin/manager-only**
columns (they are not in `CUSTOMER_ORDER_FIELDS`). They are written through
`PUT /api/orders/:orderId` (trusted branch) or via Supabase Storage uploads from the dashboard.

---

## 4. Proof of Payment

Flow: customer pays via bank → uploads proof image + reference → server stores a `Pending`
payment → admin reviews and approves → order `paymentStep` / `remainingBalance` /
`paymentHistory` advance and the next milestone unlocks.

### Backend endpoints

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| GET | `/api/payments` | Auth | Customer sees own payments; admin sees all |
| POST | `/api/payments` | Auth | Submit payment + proof (`proofImage`) |
| PUT | `/api/payments/:id` | Admin | Approve/Reject payment |
| POST | `/api/orders/:orderId/payment-reminder` | Admin/Manager | Notify customer of due payment |

### List payments (owner-scoped)

```js
app.get("/api/payments", authenticate, async (req, res) => {
  let query = supabase
    .from("dashboard_payments")
    .select("*")
    .order("createdAt", { ascending: false });

  if (req.profile?.role !== "admin" && req.user?.user_metadata?.role !== "admin") {
    query = query.eq("userId", req.user.id);
  }

  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});
```

### Submit proof of payment

```js
app.post("/api/payments", authenticate, async (req, res) => {
  const trusted = isAdminOrManager(req);

  // Customers can only send evidence fields. Status is server-owned.
  const allowed = [
    "orderId", "customerName", "customerEmail", "boatName", "amount", "phase",
    "paymentStep", "bank", "reference", "proofImage", "remainingBalance",
  ];
  const body = trusted
    ? { ...req.body }
    : Object.fromEntries(
        allowed
          .filter((k) => Object.prototype.hasOwnProperty.call(req.body, k))
          .map((k) => [k, req.body[k]])
      );

  body.userId = req.user.id;
  if (!trusted) body.status = "Pending"; // never trust client-supplied status

  if (!body.orderId || !body.amount) {
    return res.status(400).json({ error: "Missing required fields: orderId, amount" });
  }

  const { data: order } = await supabase
    .from("boat_orders").select("orderId").eq("orderId", body.orderId).single();
  if (!order) {
    return res.status(400).json({ error: "Order not found. Cannot submit payment for a non-existent order." });
  }

  const { data, error } = await supabase.from("dashboard_payments").insert(body).select();
  if (error) return res.status(500).json({ error: error.message });
  res.status(201).json(data[0]);
});
```

### Admin approves / rejects

```js
app.put("/api/payments/:id", authenticate, requireAdmin, async (req, res) => {
  const { data, error } = await adminDb
    .from("dashboard_payments")
    .update({ ...req.body, updatedAt: new Date().toISOString() })
    .eq("id", req.params.id)
    .select();

  if (error) return res.status(500).json({ error: error.message });
  res.json(data[0]);
});
```

### Payment approval side effect (order balance / step)

After the admin sets the payment to `Approved`, the dashboard advances the order.
This is the authoritative payment-gate logic (`dashpayment.js`):

```js
const order = ordersRes.data[0];
const currentStep = order.paymentStep || 0;
const cleanPriceVal = parseAmount(order.boatPrice);
const isFullPayment = (order.paymentMethod || "").toLowerCase() === "full payment";

// Full payment jumps straight to step 3 (100% gate).
const nextStep = isFullPayment ? 3 : currentStep + 1;

const phaseAmounts = isFullPayment
  ? [cleanPriceVal, 0, 0]
  : [cleanPriceVal * 0.30, cleanPriceVal * 0.40, cleanPriceVal * 0.30];

const paidSoFar = phaseAmounts.slice(0, nextStep).reduce((a, b) => a + b, 0);
const newRemaining = Math.max(0, cleanPriceVal - paidSoFar);

const paymentHistory = order.paymentHistory || [];
paymentHistory.push({
  phase: isFullPayment ? "Full Payment" : payment.phase,
  amount: parseAmount(payment.amount),
  date: new Date().toISOString(),
  status: "Approved",
  reference: payment.reference || "",
  bank: payment.bank || "",
});

const updateData = {
  paymentStep: nextStep,
  remainingBalance: newRemaining,
  paymentHistory,
};

// First payment starts construction.
if (currentStep === 0) {
  updateData.progress = 10;
  updateData.orderPhase = "Boat Construction Started";
}

await supabase.from("boat_orders").update(updateData).eq("orderId", order.orderId);
```

### Due-payment calculation (server-owned, used for reminders)

```js
// 0 = downpayment (30%), 1 = mid-construction (40%), 2 = final (30%), 3 = done
function getDuePaymentInfo(order) {
  const price = parseFloat(String(order.boatPrice || "0").replace(/[^0-9.]/g, "")) || 0;
  const remaining = Number(order.remainingBalance || 0) || 0;
  const step = Number(order.paymentStep || 0);
  const isFullPayment = String(order.paymentMethod || "").toLowerCase() === "full payment";
  const gates = { 0: 0, 1: 40, 2: 75, 3: 100 };
  const gate = isFullPayment && remaining <= 0 ? 100 : (gates[step] ?? 0);

  let due = null;
  if (isFullPayment) {
    if (step === 0) due = { label: "Full Payment", amount: remaining || price };
  } else if (step === 0) {
    due = { label: "Downpayment", amount: Math.round(price * 0.30) };
  } else if (step === 1) {
    due = { label: "Mid-Construction Payment", amount: Math.round(price * 0.40) };
  } else if (step === 2) {
    due = { label: "Final Payment", amount: Math.round(price * 0.30) };
  } else if (remaining > 0) {
    due = { label: "Final Payment", amount: remaining };
  }

  return { step, gate, price, remaining, isFullPayment, due };
}
```

### Payment reminder (in-app + email)

```js
app.post("/api/orders/:orderId/payment-reminder", authenticate, requireAdminOrManager,
  async (req, res) => {
    const { data: order } = await adminDb
      .from("boat_orders").select("*").eq("orderId", req.params.orderId).maybeSingle();
    if (!order) return res.status(404).json({ error: "Order not found" });

    const info = getDuePaymentInfo(order);
    if (!info.due || info.due.amount <= 0)
      return res.status(400).json({ error: "This order has no outstanding payment" });

    const message = req.body.message || `The ${info.due.label} of ₱${info.due.amount.toLocaleString()} is still pending.`;

    if (order.userId) {
      await adminDb.from("notifications").insert({
        userId: order.userId,
        title: "Payment Reminder",
        message,
        type: "payment_reminder",
        orderId: order.orderId,
      });
    }

    // Email via Brevo/SMTP (see EMAIL_TEMPLATES.payment_reminder)
    if (order.customerEmail) {
      const { subject, html } = EMAIL_TEMPLATES.payment_reminder({
        ...order, message,
        requiredPayment: info.due.label,
        amountDue: info.due.amount,
      });
      await sendEmail({ to: order.customerEmail, subject, html });
    }

    res.json({ success: true, phase: info.due.label, amount: info.due.amount });
  });
```

---

## 5. Analytics

Two layers exist:

1. **Server summary endpoint** — aggregate KPIs (admin/manager only).
2. **Dashboard client aggregation** — `dashanalytics.js` reads orders/payments directly
   through Supabase and computes charts (revenue per month, top boats, status mix).

### Backend endpoint

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| GET | `/api/reports/summary` | Admin/Manager | Totals + top boats |

```js
app.get("/api/reports/summary", authenticate, requireAdminOrManager, async (req, res) => {
  const { data: orders, error } = await adminDb.from("boat_orders").select("*");
  if (error) return res.status(500).json({ error: error.message });

  const totalOrders = orders.length;
  const totalRevenue = orders.reduce(
    (s, o) => s + (parseInt(String(o.boatPrice || "0").replace(/[^0-9]/g, "")) || 0),
    0
  );
  const completed = orders.filter((o) => o.status === "Completed").length;
  const pending = orders.filter(
    (o) => o.status === "Pending" || o.status === "Pending Signing"
  ).length;
  const active = orders.filter((o) => o.status === "Approved").length;

  const boatCount = {};
  orders.forEach((o) => {
    const name = o.boatName || "Unknown";
    boatCount[name] = (boatCount[name] || 0) + 1;
  });

  res.json({
    totalOrders,
    totalRevenue,
    completed,
    pending,
    active,
    topBoats: Object.entries(boatCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5),
  });
});
```

### Dashboard data loading (`dashanalytics.js`)

```js
const [{ data: orders }, { data: payments }] = await Promise.all([
  supabase.from("boat_orders").select("*"),
  supabase.from("dashboard_payments").select("*"),
]);

// Monthly revenue from approved payments
const revenueByMonth = {};
(payments || [])
  .filter((p) => p.status === "Approved")
  .forEach((p) => {
    const month = new Date(p.createdAt || p.date).toLocaleString("en-US", {
      month: "short", year: "numeric",
    });
    revenueByMonth[month] = (revenueByMonth[month] || 0) + Number(p.amount || 0);
  });

// Order status mix + top boats
const statusMix = {};
const boatCount = {};
(orders || []).forEach((o) => {
  statusMix[o.status || "Unknown"] = (statusMix[o.status || "Unknown"] || 0) + 1;
  boatCount[o.boatName || "Unknown"] = (boatCount[o.boatName || "Unknown"] || 0) + 1;
});
```

---

## 6. Environment variables (`.env`)

```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

BREVO_API_KEY=xkeysib-...
EMAIL_FROM_ADDRESS=infintyboatsystem@gmail.com
EMAIL_FROM_NAME=Infinity Boat Works

PORT=3000
SERVER_URL=http://localhost:3000
```

## 7. Run

```bash
npm install
npm start        # node server.js
```

Server: `http://localhost:3000`

---

## Endpoint summary

| Module | Endpoints |
|---|---|
| Login | `POST /api/auth/me`, `POST /api/auth/register`, `GET /api/auth/verify-email`, `POST /api/auth/resend-verification` |
| 3D Customization | `GET /api/boat-data/:boatName`, `POST /api/orders`, `PUT /api/orders/:orderId`, `POST /api/upload` |
| Progress Milestone | `GET /api/worker/my-assignments`, `PUT /api/worker/update-task/:id`, `POST /api/worker/approve-phase` |
| Proof of Payment | `GET /api/payments`, `POST /api/payments`, `PUT /api/payments/:id`, `POST /api/orders/:orderId/payment-reminder` |
| Analytics | `GET /api/reports/summary` |
```
