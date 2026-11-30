# caballero-pos

## Installateur Windows 8 configuré avec Supabase

1. Configure `SUPABASE_URL` et `SUPABASE_PUBLISHABLE_KEY` dans `.env`.
2. Applique les migrations du dossier `supabase/migrations` dans Supabase SQL Editor et active les connexions anonymes dans Supabase Auth.
3. Lance `npm run build:windows`.

La commande crée un installateur NSIS x64 dans `release-windows8-x64`, sans publication GitHub. Elle embarque uniquement l’URL Supabase et la clé publishable, puis supprime le fichier temporaire `store.env`. Le script PowerShell d’impression brute est installé à côté de `app.asar` dans les ressources de l’application. Electron 22 est utilisé pour maintenir la compatibilité avec Windows 8.

La caisse reste accessible sans Internet : les ventes et modifications sont sauvegardées localement, puis synchronisées automatiquement lorsque Supabase redevient joignable.
