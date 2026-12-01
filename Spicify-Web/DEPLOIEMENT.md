# Mettre Spicify en ligne

1. Décompresse ce dossier. Ajoute dans `public-music` les morceaux que tu as l’autorisation de partager en ligne.
2. Envoie ce dossier dans un dépôt Git privé. Connecte ce dépôt à un Web Service Render avec le runtime Docker. Garde la racine du dossier comme répertoire du service et utilise `/api/health` comme chemin de vérification.
3. Quand le déploiement est prêt, ouvre le lien HTTPS sur un téléphone, lance un titre et teste également « Installer l’appli ». C’est ce lien que tu peux envoyer à tes amis.

Render sert le site même quand ton PC est éteint. Sur la formule gratuite, le premier chargement peut prendre un moment après une période d’inactivité. Les morceaux dans `public-music` sont intégrés au déploiement. Pour changer le catalogue, mets le dossier à jour et redéploie.

Le catalogue public est accessible à toute personne qui ouvre le lien. Les favoris et les playlists des visiteurs sont enregistrés dans leur navigateur. Pour utiliser le lecteur avec un groupe privé uniquement, il faut protéger le lien avec un contrôle d’accès avant le déploiement.

- [Premier déploiement Render](https://render.com/docs/your-first-deploy)
- [Limites de la formule gratuite](https://render.com/docs/free)
