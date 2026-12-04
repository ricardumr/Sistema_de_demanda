// Função da Vercel: atende todas as rotas /api/* (o vercel.json manda tudo para cá).
// As páginas e os arquivos de public/ são servidos direto pela Vercel, sem passar por aqui.
import { handleApi } from '../server/app.js';

export default function handler(req, res) {
  return handleApi(req, res);
}
