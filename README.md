# Cashflow per iPhone: indirizzo vecchio

Dal 17/12/2026 l'app sta su https://cashflow-app-1gp.pages.dev (Cloudflare Pages). Qui resta solo una pagina di
rimando: porta all'indirizzo nuovo e il service worker cancella la vecchia copia locale dell'app. Se nel telefono ci
sono ancora voci non mandate con la vecchia app (modo con il foglio Google) la pagina non rimanda e lo dice.

Il sorgente di questa pagina è in `web/rimando/` del repository Cashflow. Non ripubblicare qui l'app con
`web/publish.sh`: si pubblica solo su Cloudflare con `web/pages.sh`.
