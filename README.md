# Secret Santa des lutins

Tirage au sort de Noël pour 8 personnes, dans l'univers de la « maison du Père Noël Vidale ».
L'organisateur saisit les prénoms et les adresses mail, puis lance le tirage. Le serveur tire au sort en secret, en respectant les interdictions, et envoie à chacun un mail avec son lien personnel.
Le lutin toque 3 fois à la porte, le Père Noël Vidale ouvre, le lutin secoue son paquet et découvre sa mission. Il peut ensuite discuter anonymement avec la personne tirée, et chaque message prévient l'autre par mail.

- Site : https://perenoelvidale.vercel.app (Vercel, projet `perenoelvidale`) · copie sur https://fvidalepro.github.io/secret-santa/ (GitHub Pages)
- Lien d'un lutin : `…/#santa-<jeton>` · lien organisateur (suivi des envois) : `…/#orga-<jeton>`
- Ancien format sans serveur, encore lu par le site : `…/#lutin-<mission encodée>`

## Organisation

| Élément | Où |
|---|---|
| Page (source) | `index.html`. `./build.sh` génère `docs/index.html`, publié par GitHub Pages depuis `/docs` |
| Serveur | Fonction Supabase `santa` (`supabase/functions/santa/index.ts`), déployée avec `--no-verify-jwt` |
| Base de données | Projet Supabase **secret-santa** (Paris, ref `wneoydakzedxmtcwxbvk`), schéma `santa`, non exposé à l'API (`supabase/migrations/`) |
| Mails | SMTP Brevo (port 465), mêmes identifiants que Juste Part, nom d'expéditeur « Père Noël Vidale » |
| Secrets | `.env` local (non versionné) : mot de passe de la base et code organisateur. Côté serveur : `BREVO_SMTP_LOGIN`, `BREVO_SMTP_KEY`, `SMTP_SENDER_EMAIL`, `SANTA_ORGANIZER_CODE`, `SANTA_SITE_URL` |

Actions du serveur (POST JSON `{ action, … }`) : `create` (code organisateur requis : tirage et envoi des mails), `status` et `resend` (organisateur), `me`, `send` et `revealed` (lutin : mail récapitulatif envoyé une seule fois, quand il a découvert sa mission). Un mail de notification part au plus toutes les 10 minutes par discussion.

L'organisateur participe aussi : ni la page ni le suivi n'affichent les paires. Il ne faut pas ouvrir les tables dans le tableau de bord Supabase.

## Commandes

```sh
./build.sh                                                                   # régénère docs/index.html
node tools/mail-art.mjs                                                      # redessine les bandeaux des mails (docs/mail/*.png, via Chrome)
(cd docs && npx vercel deploy --prod --yes --project perenoelvidale)          # publie sur Vercel
npx supabase db push --remote --yes                                          # migrations
npx supabase functions deploy santa --no-verify-jwt --project-ref wneoydakzedxmtcwxbvk --use-api --yes
```

## Reprise (état au 28/11/2026)

- **Fait et en ligne** : interface (Père Noël Vidale, animations, repères pour toucher la porte et le paquet), tirage côté serveur, mails de mission, suivi organisateur, discussions anonymes avec notification par mail. Les 8 prénoms, le budget « 80 € maximum » et les interdictions sont préremplis dans la page.
- **Testé pour de vrai** : un tirage « Test du Père Noël Vidale » avec 3 « Test-Lutin » sur des alias Gmail de François. Les 3 mails de mission et 2 mails de message sont partis. Ce tirage est **encore dans la base**.
- **Déployé le 28/11** : les boutons « Réponse rapide » et « Écrire ma réponse » dans les mails de message. Mail de mission renvoyé à Test-Lutin A et message de test de A vers la personne qu'il a tirée, tous deux partis.
- **Prochaines étapes**, chacune avec l'accord de François :
  1. François vérifie les deux mails de test dans Gmail et essaie une réponse rapide.
  2. Supprimer le tirage de test de la base.
  3. François lance le vrai tirage depuis le site, avec les 8 adresses et le code organisateur.
