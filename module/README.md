# ZimaTools — module natif ZimaOS (`zimatools.raw`)

Module **systemd-sysext** (même mécanisme que ZimaOS-Terminal, ZimaScope, Cron, Sync & Backup) :
une image squashfs fusionnée dans `/usr`, **sans Docker compose**, avec une tuile sur le tableau de bord.

> ⚠️ **Statut : préversion.** Smoke test 21/21 hors ZimaOS, puis **testé sur un vrai ZimaOS 1.8.0
> (ZimaCube, 2026-12-03)** avec l'accord de Mathieu — voir « Test sur ZimaOS réel » plus bas.
> Redémarrage testé ; **en production sur le ZimaCube depuis le 2026-12-03** (l'app Docker a été retirée).

## Test sur ZimaOS réel (ZimaCube, ZimaOS v1.8.0, 2026-12-03)

Installé à côté de l'app Docker ZimaTools (qui garde le port 8484) avec une surcharge systemd
`/etc/systemd/system/zimatools.service.d/10-test-nas.conf` : `ZIMATOOLS_PORT=8485`,
`ZIMATOOLS_DATA_DIR=/DATA/AppData/zimatools-module`, ports internes 18765/18766/18767.

| Point | Résultat |
|---|---|
| `zpkg install /tmp/.../zimatools.raw` (zpkg 2026-10-12) | OK, fusionné par systemd-sysext, `zpkg list` le montre |
| Démarrage du service à l'installation | OK (unité « enabled » via le lien `.wants` de l'image) |
| Node 22 embarqué / glibc 2.42 (Buildroot) | OK |
| `/health` (runtime `zimaos-module`, `dockerMode=sock`), UI sur :8485 depuis le LAN | OK |
| MCP `tools/list` (19 outils), conteneurs/infos/logs via docker.sock (lecture seule) | OK |
| `nvidia-smi` (`/usr/bin/nvidia-smi` → `/var/run/nvidia/bin`) | OK : NVIDIA RTX A2000 6 Go détectée, pas de stub |
| Route gateway `POST management.url/v1/gateway/routes` | OK (HTTP 201), `http://<nas>:90/v2/zimatools/health` répond |
| Tuile : fichiers `usr/share/casaos/modules/zimatools.json` + page servie par la gateway | OK ; affichage dans le tableau de bord non vérifié |
| Jeton ZimaOS invalide refusé par la vraie API utilisateur | OK ; connexion avec un vrai jeton non vérifiée |
| Unité de boot `/etc/systemd/system/zimatools-boot.service` + timer watchdog | OK ; **redémarrage du NAS testé** (voir ci-dessous) |

**Redémarrage du ZimaCube (2026-12-03 14:58 Paris)** : le module est revenu seul, sans intervention.
`/var/lib/extensions/zimatools.raw` a survécu (ZimaOS le rejoue depuis l'overlay), `systemd-sysext status`
liste `zimatools`, `zimatools.service` démarré à 13:59:17 (unité de boot + lien `.wants`), watchdog actif,
`/health` :8485 et `/v2/zimatools/health` (gateway :90) OK, route gateway ré-enregistrée (HTTP 201),
19 outils MCP, GPU RTX A2000 détecté. Les 36 conteneurs d'avant le reboot sont tous revenus Up.

Constats intégrés au module : la gateway ZimaOS écoute sur **:90** (le :80 était pris par Traefik)
→ `ZIMAOS_API_BASE` est maintenant lu dans `/etc/casaos/gateway.ini` ; l'outil
`list_docker_containers_zimaos` exigeait un argument `message` inutile (corrigé) ; le watchdog lit le
port réel dans `/run/zimatools.port` ; la tuile lit le port réel via `/v2/zimatools/health`.

## Production sur le ZimaCube (bascule du 2026-12-03, 15:19 Paris)

Le module remplace l'app Docker ZimaTools (projet CasaOS `compose-631cb449ca3be031`, images
`bobdivx/zimatools-{mcp,web}:sha-34ff518`).

- Web + `/mcp` + `/api` : `http://10.1.0.58:8484` (public : `https://zimatools.jeser.app`, tunnel
  `cloudflared` → `http://10.1.0.58:8484`, inchangé). Gateway : `http://10.1.0.58:90/v2/zimatools`.
- MCP/REST internes sur `127.0.0.1:8765/8766/8767` seulement (l'app Docker ne les publiait pas non plus).
- Surcharge `/etc/systemd/system/zimatools.service.d/20-production.conf` :
  `ZIMATOOLS_DATA_DIR=/DATA/AppData/zimatools-module` (`/DATA/AppData/zimatools` contient un ancien
  checkout git du dépôt, laissé tel quel). Le test `10-test-nas.conf` a été supprimé.
- Données migrées depuis `/DATA/AppData/zimatools-runtime/data` : `oauth.json` (clients/jetons OAuth du
  connecteur), `image-watchdog.json` ; même `ZIMATOOLS_ADMIN_PASSWORD` (dans `secrets.env`) ;
  `PUBLIC_BASE_URL=https://zimatools.jeser.app` dans `zimatools.env`. `ZIMAOS_SSH_PASSWORD` n'est plus utilisé (mode `sock`).
- Sauvegarde (root, 0700) : `/DATA/AppData/zimatools-docker-backup-20261203/`
  (`zimatools-docker-app.tgz` = dossier app CasaOS + `zimatools-runtime` + `zimatools-module` d'avant
  bascule ; `docker-inspect.json` (contient des secrets) ; `images.txt` ; `ps-before.txt` ;
  `casaos-app-dir-compose-631cb449ca3be031/` = dossier app CasaOS déplacé).

### Retour arrière vers l'app Docker

```sh
sudo systemctl stop zimatools.service zimatools-watchdog.timer   # libère le port 8484
sudo /usr/bin/zimatools-watchdog --uninstall-boot && sudo zpkg remove zimatools   # optionnel
B=/DATA/AppData/zimatools-docker-backup-20261203; P=compose-631cb449ca3be031
sudo mv $B/casaos-app-dir-$P /var/lib/casaos/apps/$P     # (ou : sudo tar -C / -xzf $B/zimatools-docker-app.tgz)
cd /var/lib/casaos/apps/$P && sudo docker compose -p $P up -d   # images sha-34ff518 toujours présentes
curl -s http://10.1.0.58:8484/health
```

## Ce que contient l'image

```
usr/bin/zimatools                         point d'entrée (lance le Node embarqué)
usr/bin/zimatools-watchdog                watchdog + contournement du démarrage au boot
usr/lib/zimatools/bin/node                runtime Node 22 officiel (vérifié SHA256 au build)
usr/lib/zimatools/launcher.mjs            lanceur : un seul processus MCP + REST + UI
usr/lib/zimatools/app/apps/mcp/{dist,node_modules}
usr/lib/zimatools/app/web/{dist,serve-dist.mjs}
usr/lib/systemd/system/zimatools.service  + zimatools-watchdog.{service,timer}
usr/share/casaos/modules/zimatools.json   déclaration de la tuile
usr/share/casaos/www/modules/zimatools/   lanceur de tuile (index.html) + icône
usr/lib/extension-release.d/extension-release.zimatools   ID=_any
```

### Pourquoi un Node embarqué (et pas Node SEA)

`mcp-framework` découvre les outils MCP en **parcourant `dist/tools/` au démarrage** et les importe
dynamiquement (ESM). Un exécutable SEA exige un seul fichier CommonJS sans accès au système de
fichiers pour le code : ça casserait cette découverte et demanderait de réécrire le chargement des
outils. Le binaire Node officiel + `dist/` + `node_modules` de prod est **exactement le même code que
l'image Docker actuelle**, sans transformation : c'est le choix le plus robuste. Coût : ~40 Mo (xz).

Limite : le binaire Node officiel demande **glibc ≥ 2.28** (Non vérifié sur ZimaOS ; ZimaOS est basé
Buildroot/glibc récent). Le wrapper `usr/bin/zimatools` affiche une erreur claire si le runtime ne
démarre pas.

## Architecture (un seul processus)

| Port | Écoute | Rôle |
|---|---|---|
| **8484** | 0.0.0.0 | UI + proxy `/api`, `/health` → REST ; `/mcp`, `/oauth`, `/.well-known` → MCP |
| 8766 | 127.0.0.1 | REST API (Hono) |
| 8765 | 127.0.0.1 | connecteur MCP OAuth → 8767 (MCP interne) |

- **Données** : `/DATA/AppData/zimatools/` (OAuth, watchdog images, `secrets.env` 0600 généré au 1er démarrage).
- **Config** : `/DATA/AppData/zimatools/zimatools.env` (KEY=VALUE, optionnel, prioritaire sur les défauts).
- **Outils fichiers** : accès direct au disque (root), racines `ZIMATOOLS_FS_ROOTS` (défaut `/media:/DATA`), écriture
  coupée par défaut (activable uniquement depuis la session admin, verrou `ZIMATOOLS_FS_WRITE=off`). Plus de
  `ZIMAOS_API_TOKEN`. Voir `docs/fs-tools.md`.
- **Docker** : `/var/run/docker.sock` en direct (service root). `ZIMATOOLS_DOCKER_MODE=sock` par défaut ;
  `auto` ou `ssh` réactivent l'ancien chemin SSH (`ZIMAOS_SSH_PASSWORD`) — fallback optionnel.
- **GPU** : `nvidia-smi` cherché dans `NVIDIA_SMI_PATH`, `/usr/bin`, `/usr/local/bin`, `/opt/nvidia/bin`,
  puis le PATH ; absent → GPU « stub », l'arbitre (Popcorn > Movies > Ollama > agents DevForge) continue. Movies (app native ZimaOS, sans hook) est détecté via `nvidia-smi` : voir `docs/gpu-movies.md`.
- **Auth ZimaOS** : `ZIMATOOLS_ZIMAOS_AUTH=1`. Un jeton de session ZimaOS (en-tête `Authorization`
  brut comme CasaOS, ou `Bearer`) est validé auprès de `GET {ZIMAOS_API_BASE}/v1/users/current`
  (cache 60 s). La tuile ouvre `http://<nas>:8484/#zimaos_token=…` ; l'UI échange ce jeton contre le
  cookie de session (`POST /api/session/zimaos`). Mot de passe admin et jeton MCP statique restent
  possibles (`secrets.env`).
- **Gateway ZimaOS** : le lanceur enregistre `POST <management.url>/v1/gateway/routes`
  `{"path":"/v2/zimatools","target":"http://127.0.0.1:8484"}` et le ré-enregistre toutes les 2 min
  (la gateway oublie ses routes quand elle redémarre). Ex. : `http://<nas>/v2/zimatools/api/gpu/status`.
- **Boot** : les unités d'une image sysext ne sont pas « enabled ». Au 1er démarrage, le service écrit
  `/etc/systemd/system/zimatools-boot.service` (hors image, persistant) qui relance le service au boot ;
  le timer watchdog (60 s) redémarre le service s'il est arrêté ou si `/health` échoue 3 fois.

## Construire

```bash
module/build.sh                    # pnpm install + build + module/artifacts/zimatools.raw
SKIP_APP_BUILD=1 module/build.sh   # réutilise apps/*/dist
unsquashfs -l module/artifacts/zimatools.raw | grep -v node_modules
module/test/smoke.sh               # test sans ZimaOS (faux docker.sock + fausse API ZimaOS)
```

Prérequis : Node 22, pnpm 10, `squashfs-tools`, `xz-utils`, `curl`. Sorties dans `module/artifacts/`
(gitignoré). CI : `.github/workflows/zimaos-module.yml` (build + smoke test ; release **brouillon**
uniquement sur un tag `module-v*`).

## Tester sur un ZimaOS NON-PROD (VM)

**Jamais sur le NAS de prod (10.1.0.58) avant validation.**

1. Créer une VM ZimaOS (Proxmox / VirtualBox / QEMU, UEFI, Secure Boot désactivé) avec l'installeur
   `zimaos_*_installer.img` de <https://github.com/IceWhaleTech/ZimaOS/releases> ; idéalement l'Alpha 2.0
   dès qu'elle sort. Activer SSH dans Paramètres → Réseau → SSH.
2. Copier le module et vérifier :
   ```bash
   scp module/artifacts/zimatools.raw module/artifacts/SHA256SUMS <user>@<vm>:/tmp/
   ssh <user>@<vm> 'cd /tmp && sha256sum -c SHA256SUMS'
   ```
3. Installer (le fichier **doit** s'appeler `zimatools.raw`, sinon `module not pass validate`) :
   ```bash
   sudo zpkg install /tmp/zimatools.raw
   ```
   Repli manuel si `zpkg` n'est pas disponible :
   `sudo cp /tmp/zimatools.raw /var/lib/extensions/ && sudo systemd-sysext refresh && sudo systemctl daemon-reload`
4. Démarrer et vérifier :
   ```bash
   sudo systemctl start zimatools.service
   systemctl status zimatools --no-pager
   curl -s http://127.0.0.1:8484/health            # {"ok":true,...,"runtime":"zimaos-module","dockerMode":"sock"}
   curl -s http://127.0.0.1/v2/zimatools/health      # via la gateway ZimaOS
   journalctl -u zimatools -n 50 --no-pager
   ```
5. Recharger le tableau de bord : tuile **ZimaTools** → ouvre `http://<vm>:8484` déjà connecté.
6. Vérifier : liste des conteneurs, start/stop d'un conteneur de test, onglet GPU (stub sans carte),
   MCP (`/mcp` avec le jeton `ZIMATOOLS_MCP_TOKEN` de `/DATA/AppData/zimatools/secrets.env`).
7. **Redémarrer la VM** et vérifier que le service revient seul (`systemctl is-active zimatools`).
8. Désinstaller :
   ```bash
   sudo /usr/bin/zimatools-watchdog --uninstall-boot
   sudo systemctl stop zimatools.service zimatools-watchdog.timer
   sudo zpkg uninstall zimatools   # commande exacte Non vérifiée ; repli : rm /var/lib/extensions/zimatools.raw && systemd-sysext refresh
   ```
   Les données restent dans `/DATA/AppData/zimatools/`.

Coexistence avec l'app Docker actuelle : les deux veulent le port **8484**. Sur la VM de test, ne pas
lancer le compose ; sur le NAS, arrêter l'app Docker avant de basculer (ou mettre `ZIMATOOLS_PORT=8485`
dans `zimatools.env`, et `port` dans le lanceur de tuile).

## Points à ajuster quand l'Alpha 2.0 sort (spec zpkg officielle non publiée)

| Point | Hypothèse actuelle (pratique communautaire / CasaOS) |
|---|---|
| Format/manifeste zpkg | squashfs sysext + `extension-release` `ID=_any`, nom de fichier = nom du module |
| Tuile | `usr/share/casaos/modules/zimatools.json` (format ZimaOS-Terminal) ; widgets dashboard 2.0 non gérés |
| Validation du jeton | `GET /v1/users/current` (CasaOS-UserService), clé `localStorage.access_token` |
| Gateway | `POST <management.url>/v1/gateway/routes`, chemin `/v2/zimatools` (API interne) |
| Démarrage au boot | unité `/etc/systemd/system/zimatools-boot.service` + timer watchdog |
| Installation/désinstallation | `zpkg install` / `zpkg uninstall` |
| Template Agent App Hana | non fait (pas de spec) |
| arm64 | `ARCH=arm64 module/build.sh` possible, non testé |

## Mise à jour

- **Depuis l'interface (0.7.0 et plus)** : bandeau « ZimaTools vX available » sur l'accueil, point sur **MCP** dans le menu,
  bouton **Update ZimaTools** (avec confirmation) sur l'accueil et la page MCP. Routes `GET /api/self-update/check` et
  `POST /api/self-update/apply` (session admin ou jeton), même logique que `zimatools.update_apply`.
- **Depuis 0.6.1 ou avant** : pas de bouton, relancer une dernière fois l'installeur en SSH
  (`curl -fsSL https://raw.githubusercontent.com/bobdivx/zimatools/main/install.sh | sudo bash`) ; les données sont gardées.

### Depuis le serveur MCP

Outils `zimatools.update_check` / `zimatools.update_apply` : voir [`docs/self-update.md`](../docs/self-update.md)
(job détaché `systemd-run`, sauvegarde, SHA-256, retour arrière automatique). **Piège zpkg** : toute image passée à
`zpkg install` doit s'appeler `zimatools.raw` — le nom du module est déduit du nom du fichier
(`zimatools-0.1.0.raw` ⇒ « module not pass validate »).
