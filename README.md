# Minuano

Fábrica Virtual Teknike: o casco da VibraFoods3D (andar, VR, teleporte, menu, binóculo, perfis de qualidade)
com o layout exportado do Teknike Layout Manager (esteiras, caixas, mezanino, túnel). Sem carrosséis.

- Planta: `public/plant.json` (gerado de `minuano-tunel-mezanino.l3d`).
- Motor do layout: `src/tlm` (cópia do `NovoLayout3D/src`). A planta original da Vibra abre com `?vibra=1`.
- Para trocar o layout: no NovoLayout3D, `npm run export:vibra -- <arquivo.l3d> "minuanov2" --update`.

```powershell
npm install
npm run dev        # https://localhost:5173 (VR na rede)  ·  npm run dev:http → http://localhost:5174
npm run build      # dist/ (é o que a Vercel publica; vercel.json incluso)
```
