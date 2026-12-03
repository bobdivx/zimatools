# Publier le module ZimaTools (Mod-Store) — procédure, NON exécutée

> Rien n'a été publié : pas de tag, pas de release, pas de PR. Chaque étape ci-dessous attend
> **l'OK explicite de Mathieu**, après test sur un ZimaOS non-prod et sortie de la spec officielle (Alpha 2.0).

## Prérequis avant publication

1. Spec zpkg / modules de l'**Alpha 2.0** publiée → ajuster les points listés dans `module/README.md`
   (section « à ajuster quand l'Alpha 2.0 sort »).
2. Test complet sur une **VM ZimaOS** (install, tuile, login ZimaOS, Docker, MCP, reboot, désinstallation).
3. Version fixée dans `package.json` (ex. `0.2.0`) + note de version.
4. OK de Mathieu.

## Étapes

1. **Tag** (déclenche `.github/workflows/zimaos-module.yml`) :
   ```bash
   git tag module-v0.2.0 && git push origin module-v0.2.0
   ```
   Le workflow construit `zimatools.raw`, lance le smoke test et crée une **release brouillon** (draft,
   prerelease) avec `zimatools.raw` + `SHA256SUMS`.
2. Vérifier la release brouillon (taille ~40 Mo, `sha256sum -c`), la tester une dernière fois sur la VM,
   puis la **publier** depuis GitHub (passer de brouillon à publiée).
3. **PR sur IceWhaleTech/Mod-Store** : ajouter l'entrée ci-dessous à `mod-v2.json` (fork → branche →
   PR). Le format `repo` est celui de `zima_cron` (`chicohaager/cron`) : le store lit la dernière release
   du dépôt et son asset `<name>.raw`.
4. Optionnel : annonce sur le forum IceWhale / Discord, et candidature au **IceWhale Makes Fund**
   (règles non publiées ; contact : community@icewhale.org).

## Entrée `mod-v2.json` (brouillon)

```json
{
    "name": "zimatools",
    "title": "ZimaTools",
    "repo": "bobdivx/zimatools"
}
```

Variante si le store exige une URL directe (format `filens` / `manticore`) :

```json
{
    "name": "zimatools",
    "title": "ZimaTools",
    "version": "0.2.0",
    "url": "https://github.com/bobdivx/zimatools/releases/download/module-v0.2.0/zimatools.raw"
}
```

## Texte de PR proposé (brouillon)

> **Add ZimaTools module**
>
> ZimaTools is a native ZimaOS module (systemd-sysext, no Docker) that adds an MCP server for AI
> agents (files, Docker containers via the local docker.sock), a REST API and a dashboard tile, plus a
> GPU arbiter (exclusive queue with priorities) for NVIDIA cards. Login uses the ZimaOS session.
> Data lives in `/DATA/AppData/zimatools`. Source and build: https://github.com/bobdivx/zimatools
> (`module/`), release asset `zimatools.raw` built by GitHub Actions.
