/**
 * Origin Studio — gestion des instances Minecraft (CentralCorp)
 *
 * - Liste les instances actives depuis /api/centralcorp/instances
 * - Memorise l'instance choisie entre deux demarrages
 * - Resout la configuration complete d'une instance (/instances/{slug}) et la valide
 * - Retombe sur l'ancien mode "instance unique" si l'API ne renvoie aucune instance
 */
import config from './config.js';

const STORAGE_KEY = 'origin-studio.selected-instance';
const LEGACY_SLUG = '__default__';
const FOLDER_RE = /^[A-Za-z0-9._-]{1,100}$/;

/** Dossier de jeu sur le disque (meme convention que l'ancien launcher : ".nom" sauf macOS). */
export function getGamePath(dataDirectory) {
    const base = process.env.APPDATA ||
        (process.platform === 'darwin' ? `${process.env.HOME}/Library/Application Support` : process.env.HOME);
    return `${base}/${process.platform === 'darwin' ? dataDirectory : `.${dataDirectory}`}`;
}

function readStored() {
    try { return localStorage.getItem(STORAGE_KEY) || ''; } catch (e) { return ''; }
}
function writeStored(slug) {
    try { localStorage.setItem(STORAGE_KEY, slug); } catch (e) { /* stockage indisponible : on garde la selection en memoire */ }
}

class InstanceManager {
    constructor() {
        this.list = [];
        this.legacy = false;
        this.globalConfig = null;
        this.selectedSlug = '';
        this.resolved = {};
        this._ready = new Promise((r) => { this._markReady = r; });
    }

    /** Se resout une fois la liste chargee et l'instance selectionnee resolue (ou en echec). */
    whenReady() { return this._ready; }

    /** Dossier de jeu de l'instance selectionnee (synchrone, pour les panneaux annexes). */
    getDataDirectory() {
        const r = this.resolved[this.selectedSlug];
        return (r && r.dataDirectory) || (this.legacy || !r ? (this.globalConfig && this.globalConfig.dataDirectory) : '') || '';
    }

    /** Charge la liste. Ne leve jamais d'exception : en cas d'echec reseau, mode historique. */
    async load(globalConfig) {
        this.globalConfig = globalConfig || {};
        const instances = await config.GetInstances();
        this.list = instances
            .filter((i) => i && typeof i.slug === 'string' && /^[a-zA-Z0-9_-]+$/.test(i.slug))
            .map((i) => ({
                id: i.id,
                slug: i.slug,
                name: String(i.name || i.slug),
                description: String(i.description || ''),
                minecraft_version: String(i.minecraft_version || ''),
                loader_type: String(i.loader_type || 'vanilla'),
                server_name: String(i.server_name || ''),
                icon: String(i.icon || ''),
            }));

        this.legacy = this.list.length === 0;
        if (this.legacy) {
            const g = this.globalConfig;
            this.list = [{
                id: 0,
                slug: LEGACY_SLUG,
                name: (g.status && g.status.nameServer) || 'Origin Studio',
                description: '',
                minecraft_version: String(g.game_version || ''),
                loader_type: g.loader && g.loader.enable ? String(g.loader.type || 'vanilla') : 'vanilla',
                server_name: (g.status && g.status.nameServer) || '',
                icon: String(g.server_icon || ''),
            }];
        }

        const stored = readStored();
        this.selectedSlug = this.list.some((i) => i.slug === stored) ? stored : this.list[0].slug;
        this.resolved = {};
        this.resolve().catch(() => { /* l'erreur sera affichee au lancement */ }).finally(() => this._markReady());
        return this.list;
    }

    getSelected() {
        return this.list.find((i) => i.slug === this.selectedSlug) || this.list[0] || null;
    }

    select(slug) {
        if (!this.list.some((i) => i.slug === slug)) return false;
        this.selectedSlug = slug;
        writeStored(slug);
        this.resolve(slug).catch(() => {}).finally(() => {
            try { window.dispatchEvent(new CustomEvent('origin:instance-changed', { detail: { slug } })); } catch (e) { /* hors navigateur */ }
        });
        return true;
    }

    /**
     * Configuration prete pour le moteur Minecraft.
     * Leve une Error au message comprehensible si les donnees sont inutilisables.
     */
    async resolve(slug = this.selectedSlug) {
        let raw;
        if (this.legacy || slug === LEGACY_SLUG) {
            raw = this.globalConfig;
        } else {
            try {
                raw = await config.GetInstance(slug);
            } catch (e) {
                throw new Error("Impossible de récupérer la configuration de l'instance (serveur injoignable ou instance désactivée).");
            }
        }

        const gameVersion = String(raw.game_version || '').trim();
        const dataDirectory = String(raw.dataDirectory || '').trim();
        if (!gameVersion) throw new Error("Cette instance n'a pas de version Minecraft définie.");
        if (!FOLDER_RE.test(dataDirectory) || dataDirectory.includes('..')) {
            throw new Error("Le dossier de jeu de cette instance est invalide.");
        }

        const loader = raw.loader || {};
        const loaderEnable = !!loader.enable;
        const loaderType = String(loader.type || '').toLowerCase();
        const loaderBuild = String(loader.build || '');
        if (loaderEnable && (!loaderType || !loaderBuild)) {
            throw new Error("Le loader de cette instance est mal configuré (type ou version manquant).");
        }

        const result = {
            ...raw,
            slug: this.legacy ? LEGACY_SLUG : slug,
            game_version: gameVersion,
            dataDirectory,
            loader: { type: loaderType, build: loaderBuild, enable: loaderEnable },
            filesUrl: config.GetFilesUrl(this.legacy ? '' : slug),
        };
        this.resolved[slug] = result;
        return result;
    }
}

export default new InstanceManager();
export { LEGACY_SLUG };
