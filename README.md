# EventUp

La plateforme des événements étudiants : découvrir, s'inscrire en un geste, retrouver son billet.
Hackathon E1/E2 ESTIAM, 15 au 17 décembre 2026.

## Stack

| Partie | Outil |
| --- | --- |
| Front | React 19, React Router 8, Tailwind CSS 4, Vite 8 |
| API | Hono sur un Cloudflare Worker (`worker/`) |
| Base de données | Cloudflare D1 (SQLite), schéma dans `db/schema.sql` |
| Hébergement | Cloudflare Workers, offre gratuite (le même Worker sert l'app et `/api/*`) |
| Mobile | PWA installable (`public/manifest.webmanifest`, `public/sw.js`) |

## Lancer en local

```bash
npm install
npm run db:local      # crée les tables et les données de démo dans la base locale
npm run dev           # http://localhost:5173
```

`npm run db:reset:local` vide la base locale et remet les données de démo.

## Comptes de test

| Rôle | E-mail |
| --- | --- |
| Étudiant | `etudiant@eventup.test` |
| Organisateur | `orga@eventup.test` |
| Administrateur | `admin@eventup.test` |

- **En local** : mot de passe commun `eventup2026`, et un bouton par rôle sur la page de connexion.
- **En ligne** : chaque compte a son propre mot de passe aléatoire, généré par `npm run db:prod-passwords`.
  Les mots de passe sont écrits dans `comptes-demo.local.md`, qui n'est jamais commité : à transmettre au jury en privé.
  Relancer la commande change tous les mots de passe et déconnecte tout le monde.

## Déployer sur Cloudflare (une seule fois)

```bash
npx wrangler login                    # ouvre le navigateur, compte Cloudflare
npx wrangler d1 create eventup-db     # copier le database_id affiché dans wrangler.jsonc
npm run db:remote                     # tables et données de démo sur la base en ligne
npm run db:prod-passwords             # mots de passe aléatoires pour les comptes en ligne
npm run deploy                        # build et mise en ligne, affiche l'URL *.workers.dev
```

Ensuite, chaque `npm run deploy` publie la nouvelle version. Si `db/schema.sql` change, relancer
`npx wrangler d1 execute eventup-db --remote --file=db/schema.sql` avant le déploiement (sans danger : il ne crée que ce qui manque).
Les fichiers de `db/migrations/` modifient des tables existantes : chacun se lance une seule fois sur une base créée avant lui.

## E-mail de confirmation (Gmail)

À l'inscription, l'API envoie un lien de confirmation valable 24 h. Tant que l'adresse n'est pas confirmée,
impossible de s'inscrire à un événement ou de demander le statut organisateur (bandeau « Renvoyer l'e-mail », 3 envois max par 15 min).
L'envoi passe par le serveur SMTP de Gmail (`worker/mail.ts`, sans service tiers, environ 500 e-mails par jour).

1. Créer un compte Gmail dédié à l'app et activer la validation en 2 étapes.
2. Créer un mot de passe d'application : https://myaccount.google.com/apppasswords
3. Le donner au Worker (chaque commande demande la valeur, rien n'est écrit dans le code) :

```bash
npx wrangler secret put SMTP_USER     # l'adresse Gmail
npx wrangler secret put SMTP_PASS     # le mot de passe d'application (16 lettres, sans espaces)
```

Tant que ces secrets ne sont pas définis en ligne, la confirmation n'est pas exigée (sinon personne ne pourrait s'inscrire) ;
elle s'active dès la seconde commande, sans redéployer. En local, elle est toujours exigée et le lien s'affiche dans le terminal du serveur.
Pour tester l'envoi réel en local, mettre `SMTP_USER=...` et `SMTP_PASS=...` dans `.dev.vars` (ignoré par git).
Les comptes de démo sont déjà confirmés.

## App Android (Play Store)

`android/` contient une app Android (Trusted Web Activity) qui ouvre le site en plein écran, sans barre de navigateur :
mêmes comptes, mêmes données, et chaque `npm run deploy` met aussi l'app à jour. Identifiant : `com.eventupcampus.app`.

- La clé de signature `android/eventup-release.keystore` et son mot de passe `android/keystore.local.properties`
  ne sont pas dans git : les sauvegarder, sans eux plus aucune mise à jour possible.
- `public/.well-known/assetlinks.json` contient l'empreinte de cette clé ; si Google Play re-signe l'app (Play App Signing),
  ajouter aussi l'empreinte affichée dans la Play Console.
- Construire (JDK 17+ et SDK Android dans `C:\Users\<vous>\Android\Sdk`, chemin dans `android/local.properties`) :

```bash
cd android
./gradlew assembleRelease bundleRelease   # APK : app/build/outputs/apk/release, AAB (Play Store) : app/build/outputs/bundle/release
```

Avant chaque nouvelle version sur le Play Store, augmenter `versionCode` dans `android/app/build.gradle` (et `appVersionCode` dans `twa-manifest.json`).

## Sécurité

- Mots de passe hachés (PBKDF2-SHA256, 100 000 itérations, sel aléatoire), jamais stockés en clair.
- Session dans un cookie `HttpOnly`, `Secure`, `SameSite=Lax` ; la base ne garde que l'empreinte SHA-256 du jeton.
- Droits vérifiés côté API pour chaque route (étudiant, organisateur propriétaire, admin), pas seulement à l'écran.
- Personne ne peut se donner un rôle : l'inscription crée toujours un étudiant, seul un admin peut changer un rôle
  (organisateur ou admin), et un admin ne peut ni modifier ni supprimer son propre compte (il reste donc toujours au moins un admin).
- Requêtes SQL toujours paramétrées (pas d'injection SQL possible) ; React échappe tout le texte affiché.
- Anti-force brute : 8 échecs de connexion par compte ou 30 par adresse IP en 15 minutes bloquent la connexion ; 10 créations de compte par IP en 15 minutes au maximum.
- Adresse e-mail confirmée par un lien à usage unique (seule l'empreinte SHA-256 du jeton est stockée, expiration 24 h).
- Requêtes venant d'un autre site refusées (protection CSRF), corps de requête limité à 32 Ko.
- En-têtes de sécurité : Content-Security-Policy, HSTS, X-Frame-Options, etc. (`public/_headers` pour les pages, `secureHeaders` pour l'API).

## Fonctionnalités

**MVP**
- Liste des événements avec image, date, lieu, catégorie et places restantes
- Fiche détaillée d'un événement
- Inscription avec gestion des places (impossible de dépasser la capacité, même avec des clics simultanés)
- Page « Mes billets »
- Création, modification et annulation d'événements par l'organisateur, avec la liste des inscrits
- Console d'administration (`/admin`) avec recherche et filtres :
  - utilisateurs : changer le rôle (étudiant, organisateur, admin), valider ou refuser les demandes organisateur,
    confirmer l'e-mail à la main, supprimer un compte (refusé tant qu'il a des événements en ligne)
  - événements : voir les inscrits, modifier, retirer, remettre en ligne
  - inscriptions : toutes les inscriptions, annulation (la liste d'attente avance automatiquement)
- Validation des organisateurs : tout le monde s'inscrit comme étudiant ; une demande « J'organise » (à l'inscription ou depuis le profil)
  arrive dans l'onglet Utilisateurs de l'admin, qui valide, refuse, ou retire le statut plus tard
- Confirmation de l'adresse e-mail à la création du compte
- Photo d'événement envoyée depuis le téléphone ou l'ordinateur (ou lien d'une image)
- Mot de passe oublié (lien par e-mail valable 1 h) ; modification du nom et du mot de passe, suppression de son compte
- E-mails : billet à l'inscription, liste d'attente, place libérée, et rappel la veille (tâche planifiée Cloudflare, toutes les heures)
- Scan des billets à l'entrée par l'organisateur (caméra du téléphone ou code tapé à la main), avec liste « entrés »
- Export des inscrits en CSV (Excel)
- Favoris (cœur sur la fiche, onglet Favoris dans « Mes billets »)
- Photo de profil ; le QR code du billet ouvre une page avec la photo, le nom, la date et la description (tout organisateur peut y valider l'entrée)
- Double authentification au choix (Profil) : code à 6 chiffres par e-mail à chaque connexion, 5 essais, renvoi après 60 s
- Billet validé à l'entrée : e-mail + notification sur le téléphone (Web Push, à activer dans « Mes billets » ; clé `VAPID_PRIVATE_KEY` créée par `node scripts/vapid-key.mjs | npx wrangler secret put VAPID_PRIVATE_KEY`)
- Agenda de tous les événements : vues jour et semaine (grille horaire façon emploi du temps), mois et année
- Questions publiques sous chaque événement, réponses de l'organisateur ; notification (et e-mail pour la réponse) à chaque échange
- Statistiques de présence pour l'organisateur (taux, arrivées par quart d'heure, pic, absents) et activité par semaine dans la console admin
- Notifications aussi pour la place libérée (liste d'attente) et le rappel de la veille
- Heure de fin et événements répétés chaque semaine ; filtres « Mes événements » et catégories dans l'agenda
- Avis après l'événement (note de 1 à 5, commentaire, moyenne de l'organisateur) ; questions signalables, modérées dans la console admin
- Céder son billet à un ami ; scan à l'entrée sans réseau (liste gardée sur le téléphone, envoi au retour du réseau)
- Questions, avis et statistiques qui se mettent à jour tout seuls
- Message de l'organisateur aux inscrits (notification, e-mail, affiché sur la page de l'événement)
- Aperçu des liens partagés (photo, titre, date et lieu de l'événement sur WhatsApp, Instagram, Discord…)
- Idées des étudiants, chacune avec sa page (description, adresse avec lien Maps, photos, aperçu au partage) : un étudiant propose, un organisateur valide, les autres votent « J'y vais » ; au seuil, un organisateur en fait un événement en un clic et les soutiens s'inscrivent en priorité 24 h (`db/demo-ideas.sql` pour la démo)
- Tests de l'API (`npm test`) lancés par GitHub à chaque pull request

**Bonus déjà en place**
- Filtres par catégorie et recherche
- Liste d'attente automatique quand c'est complet, avec promotion dès qu'une place se libère
- Billet avec QR code
- Partage d'un événement
- PWA installable sur smartphone

## Structure

```
worker/        API (index.ts : routes, auth.ts : mots de passe et sessions, mail.ts : envoi SMTP)
src/pages/     écrans (Explore, EventDetail, Tickets, Auth, Organizer, EventForm, Attendees, Admin, Profile)
src/components écrans partagés (cartes, barre d'onglets, boutons)
db/            schéma SQL, données de démo, remise à zéro
scripts/       génération des données de démo et des icônes PWA
```

## Limites connues

- Les images des événements de démo sont des photos aléatoires (picsum.photos) : à remplacer par de vraies affiches.
- Les photos envoyées sont stockées dans la base D1 (réduites à 1600 px en JPEG dans le navigateur, 1,5 Mo maximum) :
  suffisant pour la démo ; pour beaucoup d'images, passer sur Cloudflare R2.
- Les e-mails ne partent pas vers les comptes de démo (domaine réservé `.test`).
- E-mails envoyés depuis une adresse @gmail.com : ils peuvent arriver dans les spams, à vérifier avant la démo.
