# Links publicos e rodape

O componente RestaurantFooter e reutilizado na capa e na escolha de entrega
ou retirada. A identidade do Ceara continua com a mesma paleta e logo.

Os links fornecidos do Instagram e do Perfil da Empresa no Google ja estao
no mapa DEFAULT_LINKS em src/lib/restaurant-public-links.ts, vinculados ao
slug ceara-acai-burguer. O Facebook nao aparece enquanto nao houver pagina.

Nao ha migration, alteracao de pagamento, mudanca de banco ou nova
dependencia. As URLs precisam ser HTTPS em dominios aceitos para a rede.

## Alteracao por ambiente (opcional)

Em Production da Vercel, ou no arquivo de ambiente local correspondente:

```dotenv
RESTAURANT_PUBLIC_LINKS_SLUG=ceara-acai-burguer
RESTAURANT_INSTAGRAM_URL=https://www.instagram.com/cearacaiburguer/
RESTAURANT_GOOGLE_PROFILE_URL=https://share.google/EyrsPcmIoUOlagRbP
```

Nao defina RESTAURANT_FACEBOOK_URL ate criar a pagina oficial. Depois,
cadastre a URL dessa pagina. Os links de ambiente so sao usados quando o
slug coincide exatamente; valores ausentes preservam os padroes e um
valor vazio/invalido oculta aquele link. As variaveis sao configuracoes,
nao segredos. Apos mudar variaveis de ambiente, faca novo deploy.

## Reutilizacao

Para outro restaurante, customize o slug e nome da capa, cadastre os
links por ambiente (com o novo slug), ou adicione a identidade no mapa
DEFAULT_LINKS. O rodape le o slug do restaurante na tela de modalidades.
Nao reutilize os perfis do Ceara em outras marcas.

O credito para https://clintindossites.com.br permanece em ambas as telas.
