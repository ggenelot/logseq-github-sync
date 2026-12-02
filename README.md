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
| `niveau`, `priorité`, `début`, `échéance` (configurable) | champs du GitHub Project (Niveau, Priorité, Start date, Target date) ; champ date = propriété Logseq de type date |
| statut Todo / Doing / Done (issues) | champ Status du Project : Todo / In progress / Done |

## Commandes

- **GitHub : synchroniser** (palette)
  1. importe dans la page d'import les issues et PR qui n'ont pas de nœud (ouvertes seulement, sauf réglage) ;
  2. GitHub → Logseq : `pr-type`, `pr-state`, `pr-url`, `pr-updated-at`, `pr-labels`, `pr-branch`, `pr-milestone` ;
  3. titre, corps, parent, statut et champs du Project dans les deux sens, par fusion 3 voies.
- **GitHub : supprimer les doublons importés** (palette) : pour un même `pr-number`, garde le nœud hors de la page d'import (sinon le plus ancien) et supprime les autres blocs de la page d'import sans enfants.
- **GitHub : diagnostic** (palette) : écrit dans la page « GitHub diagnostic » ce que le graphe et GitHub renvoient réellement (compte rendu de la dernière synchronisation avec ses avertissements et les nœuds en erreur, version de Logseq, classes, propriétés, nœuds trouvés, champs du Project). Ne modifie rien d'autre ; le token n'y figure pas.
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
- Jamais de merge ni de modification de labels sur GitHub.
- Status du Project : un statut Logseq sans équivalent (Backlog, waiting…) n'est pas envoyé ; le Project garde alors la main. Premier passage : un projet sans statut ou en Todo prend le Status du Project.
- Propriété existante de l'utilisateur (ex. `rôle`, de type nœud) : utilisée telle quelle, par titre de page. Une valeur du Project sans page correspondante crée la page (taggée par la classe de la propriété). Une valeur Logseq qui n'est pas une option du Project est une erreur sur le nœud.
- Champ date : une ancienne propriété texte est convertie en date (valeurs reprises ; une valeur illisible est reprise du Project).
- Champs du Project : choix unique = nom d'une option existante, date = AAAA-MM-JJ ; un élément absent du Project y est ajouté quand Logseq a une valeur. Project inaccessible : avertissement, le reste est synchronisé.
- `pr-number`, statut et valeurs fixes sont lus et vérifiés dans la base (requêtes Datalog), pas seulement via l'API des propriétés.
- Classes `projet` et `PR` désignées par leur uuid (un titre peut désigner une page homonyme qui n'est pas une classe : « Not a tag »).
- Les propriétés créées par logseq-myst (`pr-number`, `pr-state`, …) sont réutilisées telles quelles.

## Réglages

Dépôt (`owner/nom`), token fin (Issues, Pull requests et Contents en lecture et écriture), page d'import, import des fermées, propriétés par défaut ajoutées si absentes (`scope:: thèse`, une par ligne), numéro du Project et correspondance des champs (`niveau:: Niveau`, une par ligne ; token classique avec le scope `project`), branche de base, requête d'exclusion (requête simple, bloc `#+BEGIN_QUERY` ou Datalog renvoyant des uuid).

## Développement

```bash
npm install --legacy-peer-deps
npm test
npm run build   # puis « Load unpacked plugin » sur ce dossier
```
