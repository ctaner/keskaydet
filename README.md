# KesKaydet

Tarayıcıda ekran + kamera + ses kaydı, iki katmanlı (video + ses) zaman çizelgesinde kesme ve MP4 indirme. Sunucu yoktur; video cihazdan çıkmaz.

## GitHub Pages'te yayınlama
1. GitHub'da `keskaydet` adlı yeni, **Public** bir depo açın.
2. Bu klasörün **içindekileri** (vendor klasörü dahil) depoya yükleyin: *Add file → Upload files*.
3. *Settings → Pages → Deploy from a branch → main / (root) → Save*.
4. Adres: `https://ctaner.github.io/keskaydet/`

## Kamera zoom
1×–4× dijital zoom. Kaydırıcı veya önizleme üzerinde fare tekerleği; kadrajı sürükleyerek kaydırın. Kayıt sırasında da değiştirilebilir.

## Kısayollar
| Tuş | İşlev |
|---|---|
| S, B veya Ctrl/Cmd+B | Oynatma çizgisinden kes (kayıtta: Ctrl+B kesme noktası) |
| C | Makas modu |
| Del | Seçili parçayı sil |
| Ctrl+Z / Ctrl+Y | Geri al / yinele |
| Boşluk | Oynat / durdur |
| ← → (Shift) | 1 kare (1 sn) |
| Ctrl + tekerlek | Zaman çizelgesini yakınlaştır |

## Tarayıcı notları
- En iyi: güncel masaüstü Chrome veya Edge. Yüzen kontrol paneli yalnızca Chromium tabanlı tarayıcılarda vardır.
- Sistem sesi: Windows'ta tüm ekran veya sekme paylaşımında; macOS'ta çoğunlukla yalnızca sekme paylaşımında.
- Kayıt ve dışa aktarma bellekte tutulur; çok uzun kayıtları bölerek alın.

## Kullanılan kitaplık
[Mediabunny](https://mediabunny.dev) ve AAC kodlayıcı eklentisi (MPL-2.0), `vendor/` klasöründe.
