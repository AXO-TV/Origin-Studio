/**
 * Origin Studio — fond d'écran du launcher (source unique)
 *
 * Priorité : fond de l'instance sélectionnée (CentralCorp) > fond du rôle > fond général
 * (launcher_background) > fond Origin Studio par défaut. Fondu enchaîné entre deux fonds.
 */
import instances from './instances.js';

const FALLBACK = '../src/assets/images/background/light.jpg';
const OVERLAY = 'linear-gradient(rgba(9, 27, 48, 0.55), rgba(9, 27, 48, 0.75))';
const isUrl = (u) => typeof u === 'string' && /^https?:\/\//.test(u);

let currentUrl = '';
let token = 0;

export function getBackgroundUrl(config, account) {
    config = config || {};
    const selected = instances.getSelected();
    const resolved = selected ? instances.resolved[selected.slug] : null;
    const specific = resolved && resolved.instance && resolved.instance.background;
    if (isUrl(specific)) return specific;

    if (config.role_data && account && account.user_info && account.user_info.role) {
        for (const key in config.role_data) {
            const role = config.role_data[key];
            if (role && role.name === account.user_info.role.name && isUrl(role.background)) return role.background;
        }
    }
    if (isUrl(config.launcher_background)) return config.launcher_background;
    return FALLBACK;
}

function paint(url) {
    if (!document.body.style.backgroundColor) document.body.style.backgroundColor = '#091B30';
    const layer = document.createElement('div');
    layer.className = 'bg-layer';
    layer.style.cssText = 'position:fixed;inset:0;z-index:-1;opacity:0;transition:opacity .6s ease;' +
        `background:${OVERLAY}, url("${url.replace(/"/g, '%22')}") center / cover no-repeat;`;
    document.body.appendChild(layer);
    requestAnimationFrame(() => requestAnimationFrame(() => { layer.style.opacity = '1'; }));
    setTimeout(() => {
        document.querySelectorAll('.bg-layer').forEach((l) => { if (l !== layer) l.remove(); });
    }, 700);
}

/** Précharge le fond courant (utilisé par l'écran de chargement). */
export function preloadBackground(config, account) {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = img.onerror = () => resolve();
        img.src = getBackgroundUrl(config, account);
    });
}

/** Applique le fond ; si l'image est introuvable, retombe sur le fond par défaut. */
export function applyBackground(config, account) {
    return new Promise((resolve) => {
        const url = getBackgroundUrl(config, account);
        if (url === currentUrl) return resolve();
        const mine = ++token;
        const img = new Image();
        img.onload = () => {
            if (mine === token) { currentUrl = url; paint(url); }
            resolve();
        };
        img.onerror = () => {
            if (mine === token && url !== FALLBACK) { currentUrl = FALLBACK; paint(FALLBACK); }
            resolve();
        };
        img.src = url;
    });
}
