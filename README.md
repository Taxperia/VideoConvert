<div align="center">

<img width="760" src="https://art.maximjsx.com/api/banner?title=TaxVideoConvert&font=poppins&layout=split&backdrop=flat&pattern=waves&colors=ffffff,ffffff&background=12263f,1d4e89,2a9d8f&subtitle=Video%20indir,%20d%C3%B6n%C3%BC%C5%9Ft%C3%BCr,%20sesini%20ay%C4%B1r&height=280" alt="TaxVideoConvert">

YouTube videolarını en yüksek kalitede önizleyin, kesin ve istediğiniz formatta dışa aktarın.

[![Sürüm](https://img.shields.io/github/v/release/Taxperia/VideoConvert?label=s%C3%BCr%C3%BCm&color=1d4e89)](https://github.com/Taxperia/VideoConvert/releases/latest)
[![Windows](https://img.shields.io/badge/Windows-x64-1d4e89)](https://github.com/Taxperia/VideoConvert/releases/latest)
[![Electron](https://img.shields.io/badge/Electron-45-2a9d8f?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Lisans](https://img.shields.io/badge/lisans-Apache--2.0-2a9d8f)](LICENSE)

<a href="https://github.com/Taxperia/VideoConvert/releases/latest"><img height="46" src="https://art.maximjsx.com/api/button?text=Windows%20i%C3%A7in%20indir&color=1d4e89&icon=box" alt="Windows için indir"></a>

[Kullanım](#kullanım) | [Kaynaktan çalıştırma](#kaynaktan-çalıştırma) | [Güvenlik](#güvenlik) | [Hata bildir](https://github.com/Taxperia/VideoConvert/issues)

</div>

TaxVideoConvert, içerik üreticileri için geliştirilmiş bir masaüstü uygulamasıdır. Kendi kanalınızdaki bir videonun bağlantısını yapıştırırsınız, uygulama videoyu 8K'ya kadar önizler, istediğiniz bölümü keser ve seçtiğiniz formatta kaydeder. Arayüz Türkçe ve İngilizcedir, sekiz renk teması vardır.

## Öne çıkan özellikler

- **Kayıpsız kesim:** `copy` codec modu videoyu yeniden kodlamadan saniyeler içinde keser
- **Format desteği:** MP4, MKV ve WebM; H.264, HEVC, VP9 ve AV1
- **Profesyonel seçenekler:** ProRes, Opus, FLAC ve PCM (WAV)
- **Güvenli proxy:** önizleme sırasında CORS hatalarını aşar, SSRF korumalıdır

## Kurulum

[Son sürümden](https://github.com/Taxperia/VideoConvert/releases/latest) `TaxVideoConvert-Setup` ile başlayan `.exe` dosyasını indirip çalıştırın. FFmpeg ve yt-dlp uygulamayla birlikte gelir.

## Kullanım

1. Ana ekrandaki kutuya YouTube bağlantısını yapıştırın.
2. Zaman çizelgesinde başlangıç ve bitiş noktalarını seçin.
3. Sağdaki panelden modu, kaliteyi ve codec'i ayarlayın.
4. **Dışa Aktar** düğmesine basın ve kaydedilecek yeri seçin.

| İstediğiniz | Seçmeniz gereken |
|---|---|
| Videoyu saniyeler içinde, kalite kaybı olmadan kesmek | Video ve ses codec'i `copy` |
| Her cihazda açılan bir dosya | MP4, `libx264`, `AAC` |
| Daha küçük dosya | `libx265`, `libvpx-vp9` veya `libaom-av1` |
| Kurgu programında kullanmak | `prores_ks` |
| Sadece ses | **Sadece Ses** modu ve MP3, Opus, FLAC veya PCM (WAV) |

<details>
<summary>Bütün seçenekler</summary>

| Ayar | Değerler |
|---|---|
| Mod | Video + Ses, Sadece Video, Sadece Ses |
| Kalite | Otomatik, 144p, 240p, 360p, 480p, 720p, 1080p, 1440p, 2160p, 4320p |
| Dosya türü | MP4, MKV, WebM |
| Video codec'i | copy, H.264, HEVC, VP9, AV1, ProRes |
| Ses codec'i | copy, AAC, Opus, MP3, FLAC, PCM (WAV) |
| Tema | Koyu, Açık, Mavi, Mor, Yeşil, Kırmızı, Turuncu, Camgöbeği |

</details>

## Kaynaktan çalıştırma

[Node.js](https://nodejs.org/) 22.12 veya üzeri ve npm gerekir.

```sh
git clone https://github.com/Taxperia/VideoConvert.git
cd VideoConvert
npm install
npm start
```

| Komut | Ne yapar |
|---|---|
| `npm test` | Testleri çalıştırır |
| `npm run dist-win` | Windows kurulum dosyasını oluşturur |
| `npm run dist-win-portable` | Kurulum gerektirmeyen sürümü oluşturur |

Uygulama Electron ve Node.js ile yazılmıştır. Önizleme için içinde Express.js ile çalışan küçük bir proxy vardır, video işlemleri FFmpeg (`ffmpeg-static`) ve yt-dlp ile yapılır.

<details>
<summary>FFmpeg ve yt-dlp'yi elle eklemek</summary>

Uygulama önce `vendor` klasörüne bakar. Orada bulamazsa `node_modules` içindeki veya sistem PATH'indeki programları kullanır. Yayınlanacak sürümler için `vendor` klasörü önerilir:

```
VideoConvert/
├── main.js
├── package.json
└── vendor/
    ├── ffmpeg/
    │   └── ffmpeg.exe
    └── yt-dlp/
        └── win/
            └── yt-dlp.exe
```

</details>

<details>
<summary>Yeni sürüm yayınlamak</summary>

`v` ile başlayan bir tag gönderildiğinde GitHub Actions Windows kurulum dosyasını oluşturur ve GitHub Release'e yükler. GitHub aynı sayfaya kaynak kodun `zip` ve `tar.gz` arşivlerini de ekler. Değişiklikleri commit ettikten sonra:

```sh
npm version patch
git push origin main --tags
```

`npm version patch` sürümü örneğin `1.0.9`'dan `1.0.10`'a yükseltir, commit oluşturur ve `v1.0.10` tag'ini ekler.

</details>

## Güvenlik

- **SSRF koruması:** Önizleme proxy'si yerel ve ayrılmış ağlara (localhost, 192.168.x.x, 100.64.0.0/10 gibi) istek göndermez. Yönlendirmeler de aynı denetimden geçer.
- **Bağlantı denetimi:** yt-dlp'ye yalnızca `http` ve `https` adresleri iletilir.
- **Dosya erişimi:** Yalnızca kaydet penceresinde seçtiğiniz dosyaya yazılır.
- **yt-dlp güncellemesi:** Kurulu uygulama günde en çok bir kez resmi yt-dlp sürümünü denetler. İndirilen dosya SHA-256 ile doğrulanır.
- **Bağımlılıklar:** Sürümler elle güncellenir. Yayından önce `npm audit` ve `npm test` çalıştırın.

Bir güvenlik açığı bulursanız [SECURITY.md](SECURITY.md) dosyasına bakın.

## Katkı

Pull request göndermeden önce [CONTRIBUTING.md](CONTRIBUTING.md) dosyasını okuyun.

## Lisans

[Apache License 2.0](LICENSE)
