# KesKaydet

Tarayıcıda ekran + kamera + ses kaydı, `Ctrl+B` ile kesme ve MP4 indirme. Sunucu yoktur; video cihazdan çıkmaz.

## GitHub Pages'te yayınlama
1. GitHub'da `keskaydet` adlı yeni, **Public** bir depo açın.
2. Bu klasörün **içindekileri** (vendor klasörü dahil) depoya yükleyin: *Add file → Upload files*.
3. *Settings → Pages → Deploy from a branch → main / (root) → Save*.
4. Adres: `https://ctaner.github.io/keskaydet/`

## Kısayollar
| Tuş | İşlev |
|---|---|
| Ctrl/Cmd + B | Kayıtta kesme noktası; düzenlemede böl |
| Del | Seçili parçayı at / geri getir |
| Ctrl + Z | Geri al |
| Boşluk | Oynat / durdur |
| ← → (Shift) | 1 sn (0,1 sn) ilerle |

## Tarayıcı notları
- En iyi: güncel masaüstü Chrome veya Edge. Yüzen kontrol paneli yalnızca Chromium tabanlı tarayıcılarda vardır.
- Sistem sesi: Windows'ta tüm ekran veya sekme paylaşımında; macOS'ta çoğunlukla yalnızca sekme paylaşımında.
- Kayıt ve dışa aktarma bellekte tutulur; çok uzun kayıtları bölerek alın.

## Kullanılan kitaplık
[Mediabunny](https://mediabunny.dev) ve AAC kodlayıcı eklentisi (MPL-2.0), `vendor/` klasöründe.
