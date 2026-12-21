import { supabase, API_BASE } from "./supabase.js";

const DEFAULT_IDS = {
    bell: "adminNotifBell",
    badge: "adminNotifBadge",
    dropdown: "adminNotifDropdown",
    list: "adminNotifList",
    markAll: "adminMarkAllRead",
    lastViewedKey: "adminNotifLastViewed",
    profileDropdown: "adminProfileDropdown",
};

let initialized = false;

function notificationLink(n) {
    if (n.type === "delivery_confirm" || n.type === "delivery_status") return "delivery.html";
    if (n.orderId) return "dashprogress.html";
    return "";
}

async function loadStaffNotifications() {
    try {
        const { data: { session } } = await supabase.auth.getSession();
        const token = session?.access_token;
        if (!token || !API_BASE) return [];
        const res = await fetch(API_BASE + "/notifications", {
            headers: { Authorization: "Bearer " + token }
        });
        const body = await res.json().catch(() => []);
        if (!res.ok) throw new Error(body.error || ("HTTP " + res.status));
        return (Array.isArray(body) ? body : []).map(n => ({
            id: n.id,
            msg: `${n.title || "Notification"} — ${n.message || ""}`,
            time: n.createdAt || n.created_at || new Date().toISOString(),
            link: notificationLink(n)
        }));
    } catch (e) {
        console.error("Failed to load staff notifications:", e);
        return [];
    }
}

function renderStaffNotifications(notes, ids) {
    const badge = document.getElementById(ids.badge);
    const list = document.getElementById(ids.list);
    if (!badge || !list) return;

    const lastViewed = parseInt(localStorage.getItem(ids.lastViewedKey) || "0");
    const unreadCount = notes.filter(n => new Date(n.time).getTime() > lastViewed).length;

    if (notes.length === 0) {
        badge.style.display = "none";
        list.innerHTML = '<div class="notif-empty">No notifications</div>';
        return;
    }

    if (unreadCount > 0) {
        badge.style.display = "inline";
        badge.textContent = unreadCount;
    } else {
        badge.style.display = "none";
    }

    list.innerHTML = notes.map(n => `
        <div class="notif-item" data-link="${n.link || ""}">
            <div class="notif-dot"></div>
            <div class="notif-content">
                <p>${n.msg}</p>
                <span>${new Date(n.time).toLocaleDateString()}</span>
            </div>
        </div>
    `).join("");

    list.querySelectorAll(".notif-item").forEach(item => {
        item.addEventListener("click", () => {
            document.getElementById(ids.dropdown)?.classList.remove("show");
            const link = item.dataset.link;
            if (link) window.location.href = link;
        });
    });
}

export async function initStaffNotifications(overrides = {}) {
    if (initialized) return;
    const ids = { ...DEFAULT_IDS, ...overrides };
    const bell = document.getElementById(ids.bell);
    const dropdown = document.getElementById(ids.dropdown);
    if (!bell || !dropdown) return;
    initialized = true;

    bell.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        localStorage.setItem(ids.lastViewedKey, Date.now());
        const badge = document.getElementById(ids.badge);
        if (badge) badge.style.display = "none";
        dropdown.classList.toggle("show");
        document.getElementById(ids.profileDropdown)?.classList.remove("show");
    });

    document.addEventListener("click", (e) => {
        if (!bell.contains(e.target) && !dropdown.contains(e.target)) {
            dropdown.classList.remove("show");
        }
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") dropdown.classList.remove("show");
    });

    document.getElementById(ids.markAll)?.addEventListener("click", async (e) => {
        e.stopPropagation();
        localStorage.setItem(ids.lastViewedKey, Date.now());
        const badge = document.getElementById(ids.badge);
        if (badge) badge.style.display = "none";
        dropdown.classList.remove("show");
        try {
            const { data: { session } } = await supabase.auth.getSession();
            const token = session?.access_token;
            if (token && API_BASE) {
                await fetch(API_BASE + "/notifications/read-all", {
                    method: "POST",
                    headers: { Authorization: "Bearer " + token }
                });
            }
        } catch (err) {
            console.error("Failed to mark notifications read:", err);
        }
    });

    renderStaffNotifications(await loadStaffNotifications(), ids);
}

if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => initStaffNotifications());
    } else {
        initStaffNotifications();
    }
}
