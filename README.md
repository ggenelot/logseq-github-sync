# logseq-github-sync

Plugin Logseq (graphe DB) : synchronise les projets `#projet` avec les issues et PR d'un dépôt GitHub.

## Correspondance

| Logseq | GitHub |
|---|---|
| bloc `#projet` avec `pr-number` | issue ou PR (numérotation commune) |
| `#PR` en plus | PR |
| titre du bloc (sans les tags) | titre |
| `pr-body` | corps |
| `projet-parent` (nœud) | sous-issue ; pour une PR, premier « Closes #n » |
| statut natif (Done, Canceled, autre) | fermée (terminée), fermée (non prévue), ouverte ; PR mergée = Done |
| `niveau` | label `niveau:…` (filtrable dans les issues et les vues Projects) |

## Commandes

- **GitHub : synchroniser** (palette)
  1. importe dans la page d'import les issues et PR qui n'ont pas de nœud (ouvertes seulement, sauf réglage) ;
  2. GitHub → Logseq : `pr-type`, `pr-state`, `pr-url`, `pr-updated-at`, `pr-labels`, `pr-branch`, `pr-milestone` ;
  3. titre, corps, parent, statut et niveau dans les deux sens, par fusion 3 voies.
- **GitHub : supprimer les doublons importés** (palette) : pour un même `pr-number`, garde le nœud hors de la page d'import (sinon le plus ancien) et supprime les autres blocs de la page d'import sans enfants.
- **GitHub : créer une issue / une PR pour ce projet** (commande `/` ou clic droit sur la puce) : crée l'issue, ou la branche puis la PR (avec « Closes #n » si le projet a un parent), puis synchronise.

## Règles

- Un projet sans `pr-number`, ou renvoyé par la requête d'exclusion, n'est jamais modifié.
- Requête d'exclusion invalide : rien n'est synchronisé.
- Un `pr-number` présent mais illisible : aucun import (évite les doublons), message « import suspendu ».
- Les deux côtés ont changé : rien n'est écrit, `sync-status = error`, `sync-error` nomme le champ. Aligner un côté sur l'autre.
- Titre d'un nœud jamais synchronisé (ancien nœud) différent de GitHub : conflit, jamais d'envoi.
- Parent d'une PR : se change dans le corps (« Closes #n »), pas dans `projet-parent`.
- Statut d'une PR : lu seulement (pas de merge ni de fermeture depuis Logseq).
- Statut d'un nœud jamais synchronisé : Done/Canceled face à une issue ouverte = conflit.
- Même numéro sur deux nœuds : les deux en erreur.
- Sur GitHub, seuls les labels `niveau:…` sont modifiés ; jamais de merge.
- `pr-number`, statut et valeurs fixes sont lus et vérifiés dans la base (requêtes Datalog), pas seulement via l'API des propriétés.
- Les propriétés créées par logseq-myst (`pr-number`, `pr-state`, …) sont réutilisées telles quelles.

## Réglages

Dépôt (`owner/nom`), token fin (Issues, Pull requests et Contents en lecture et écriture), page d'import, import des fermées, propriétés par défaut ajoutées si absentes (`scope:: thèse`, une par ligne), branche de base, requête d'exclusion (requête simple, bloc `#+BEGIN_QUERY` ou Datalog renvoyant des uuid).

## Développement

```bash
npm install --legacy-peer-deps
npm test
npm run build   # puis « Load unpacked plugin » sur ce dossier
```
