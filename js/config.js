// Configuração do mapa publicado.
//
// PROXY_NUVEM: endereço do teu Cloudflare Worker (tools/cloudflare-worker.js), p. ex.
//   "https://mapa-portugal.o-teu-nome.workers.dev"
// É ele que traz os aviões e os incêndios quando o mapa está no GitHub Pages.
// Vazio = sem proxy na nuvem (usa o servidor local se existir, senão tenta direto).
// Para experimentar sem editar este ficheiro: abrir o mapa com ?proxy=https://… (fica memorizado neste navegador;
// ?proxy=0 esquece-o).
export const PROXY_NUVEM = "https://mapa-portugal.miguelclaudiojesus.workers.dev";
