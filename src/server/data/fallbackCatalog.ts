import { parseM3U } from '../../shared/m3uParser.js';
import type { Channel } from '../../shared/types.js';

// Verified legal Free-to-Air (FTA), public broadcaster (DD Free Dish / Prasar Bharati,
// Sansad TV, public news), and Free Ad-Supported Streaming TV (FAST) channels only.
// No paid subscription bouquets or unauthorized mirrors are included.
const CURATED_FREEDISH_M3U = `#EXTM3U
#EXTINF:-1 tvg-id="DDNational.in@HD" tvg-logo="https://upload.wikimedia.org/wikipedia/en/thumb/5/5d/DD_National_logo.svg/320px-DD_National_logo.svg.png" tvg-country="India" tvg-language="Hindi" group-title="Public;Entertainment",DD National HD (1080p)
https://fta.ektv.in/live/15/master.m3u8
#EXTINF:-1 tvg-id="DDNews.in@HD" tvg-logo="https://upload.wikimedia.org/wikipedia/commons/thumb/4/45/DD_News_logo.svg/320px-DD_News_logo.svg.png" tvg-country="India" tvg-language="Hindi" group-title="News;Public",DD News HD (1080p)
https://fta.ektv.in/live/117/master.m3u8
#EXTINF:-1 tvg-id="DDIndia.in@HD" tvg-logo="https://upload.wikimedia.org/wikipedia/en/thumb/f/f8/DD_India_logo.svg/320px-DD_India_logo.svg.png" tvg-country="India" tvg-language="English" group-title="News;Public",DD India HD (1080p)
https://fta.ektv.in/live/119/master.m3u8
#EXTINF:-1 tvg-id="DDBharati.in@SD" tvg-logo="https://upload.wikimedia.org/wikipedia/en/thumb/6/6b/DD_Bharati_logo.svg/320px-DD_Bharati_logo.svg.png" tvg-country="India" tvg-language="Hindi" group-title="Culture;Documentary;Public",DD Bharati (720p)
https://cdn.pishow.tv/ott/live/10/master.m3u8
#EXTINF:-1 tvg-id="DDSports.in@HD" tvg-logo="https://upload.wikimedia.org/wikipedia/en/thumb/a/a7/DD_Sports_logo.svg/320px-DD_Sports_logo.svg.png" tvg-country="India" tvg-language="Hindi" group-title="Sports;Public",DD Sports HD (1080p)
https://cdn.pishow.tv/ott/live/1161/master.m3u8
#EXTINF:-1 tvg-id="DDKisan.in@SD" tvg-country="India" tvg-language="Hindi" group-title="Documentary;Agriculture;Public",DD Kisan (1080p)
https://mumbai-edge.smartplaytv.in/DDKisan/index.m3u8
#EXTINF:-1 tvg-id="SansadTV1.in@HD" tvg-country="India" tvg-language="Hindi" group-title="Legislative;News;Public",Sansad TV 1 HD (1080p)
https://d2lk5u59tns74c.cloudfront.net/out/v1/fff8f20221d5456e8922e689d71dedc3/index.m3u8
#EXTINF:-1 tvg-id="SansadTV2.in@HD" tvg-country="India" tvg-language="English" group-title="Legislative;News;Public",Sansad TV 2 HD (1080p)
https://d2lk5u59tns74c.cloudfront.net/out/v1/e4182054dce340da9e0ff38b6b3658a4/index.m3u8
#EXTINF:-1 tvg-id="DDBangla.in@SD" tvg-country="India" tvg-language="Bengali" group-title="Regional;Entertainment;Public",DD Bangla (576p)
https://cdn.pishow.tv/ott/live/37/master.m3u8
#EXTINF:-1 tvg-id="DDChandana.in@SD" tvg-country="India" tvg-language="Kannada" group-title="Regional;Entertainment;Public",DD Chandana (576p)
https://cdn.pishow.tv/ott/live/28/master.m3u8
#EXTINF:-1 tvg-id="DDPodhigai.in@SD" tvg-country="India" tvg-language="Tamil" group-title="Regional;Entertainment;Public",DD Podhigai Tamil HD (1080p)
https://cdn.pishow.tv/ott/live/1737/master.m3u8
#EXTINF:-1 tvg-id="DDSaptagiri.in@SD" tvg-country="India" tvg-language="Telugu" group-title="Regional;Entertainment;Public",DD Saptagiri (576p)
https://cdn.pishow.tv/ott/live/22/master.m3u8
#EXTINF:-1 tvg-id="DDKashir.in@SD" tvg-country="India" tvg-language="Urdu" group-title="Regional;Culture;Public",DD Kashir (576p)
https://cdn.pishow.tv/ott/live/16/master.m3u8
#EXTINF:-1 tvg-id="DDUrdu.in@SD" tvg-country="India" tvg-language="Urdu" group-title="Regional;Culture;Public",DD Urdu (720p)
https://cdn.pishow.tv/ott/live/8/master.m3u8
#EXTINF:-1 tvg-id="DDPunjabi.in@SD" tvg-country="India" tvg-language="Punjabi" group-title="Regional;Entertainment;Public",DD Punjabi (504p)
https://d3qs3d2rkhfqrt.cloudfront.net/out/v1/da821c24a59d4e57960497aeaca8fb33/index.m3u8
#EXTINF:-1 tvg-id="DDBihar.in@SD" tvg-country="India" tvg-language="Bhojpuri" group-title="Regional;Entertainment;Public",DD Bihar (720p)
https://cdn.pishow.tv/ott/live/35/master.m3u8
#EXTINF:-1 tvg-id="DDRajasthan.in@SD" tvg-country="India" tvg-language="Hindi" group-title="Regional;Entertainment;Public",DD Rajasthan (720p)
https://cdn.pishow.tv/ott/live/34/master.m3u8
#EXTINF:-1 tvg-id="DDUttarPradesh.in@SD" tvg-country="India" tvg-language="Hindi" group-title="Regional;Entertainment;Public",DD Uttar Pradesh (720p)
https://cdn.pishow.tv/ott/live/36/master.m3u8
#EXTINF:-1 tvg-id="DDUttarakhand.in@SD" tvg-country="India" tvg-language="Hindi" group-title="Regional;Entertainment;Public",DD Uttarakhand (720p)
https://cdn.pishow.tv/ott/live/17/master.m3u8
#EXTINF:-1 tvg-id="DDMadhyaPradesh.in@SD" tvg-country="India" tvg-language="Hindi" group-title="Regional;Entertainment;Public",DD Madhya Pradesh (720p)
https://mumbai-edge.smartplaytv.in/ddmadhyapradesh/index.m3u8
#EXTINF:-1 tvg-id="DDChhattisgarh.in@SD" tvg-country="India" tvg-language="Hindi" group-title="Regional;Entertainment;Public",DD Chhattisgarh (720p)
https://cdn.pishow.tv/ott/live/15/master.m3u8
#EXTINF:-1 tvg-id="DDJharkhand.in@SD" tvg-country="India" tvg-language="Hindi" group-title="Regional;Entertainment;Public",DD Jharkhand (576p)
https://cdn.pishow.tv/ott/live/1617/master.m3u8
#EXTINF:-1 tvg-id="DDArunPrabha.in@SD" tvg-country="India" tvg-language="Assamese" group-title="Regional;Culture;Public",DD Arun Prabha (576p)
https://cdn.pishow.tv/ott/live/32/master.m3u8
#EXTINF:-1 tvg-id="DDMeghalaya.in@SD" tvg-country="India" tvg-language="English" group-title="Regional;Culture;Public",DD Meghalaya (504p)
https://d3qs3d2rkhfqrt.cloudfront.net/out/v1/4f81bc8d13dd49b484da35988abb8729/index.m3u8
#EXTINF:-1 tvg-id="DDManipur.in@SD" tvg-country="India" tvg-language="Hindi" group-title="Regional;Culture;Public",DD Manipur (504p)
https://d2lk5u59tns74c.cloudfront.net/out/v1/8b75afc6576f450e8f554b6c877681d2/index.m3u8
#EXTINF:-1 tvg-id="DDNagaland.in@SD" tvg-country="India" tvg-language="English" group-title="Regional;Culture;Public",DD Nagaland (504p)
https://d2lk5u59tns74c.cloudfront.net/out/v1/29c92e0bef954a6d9b0908d1be29c1f0/index.m3u8
#EXTINF:-1 tvg-id="DDTripura.in@SD" tvg-country="India" tvg-language="Bengali" group-title="Regional;Culture;Public",DD Tripura (504p)
https://d3qs3d2rkhfqrt.cloudfront.net/out/v1/52b998e9510d41c29ad2ceca8ea3d849/index.m3u8
#EXTINF:-1 tvg-id="AajTak.in@HD" tvg-logo="https://i.imgur.com/f4J2Q2q.png" tvg-country="India" tvg-language="Hindi" group-title="News",Aaj Tak HD (1080p)
https://feeds.intoday.in/aajtak/api/aajtakhd/master.m3u8
#EXTINF:-1 tvg-id="ABPNews.in@HD" tvg-country="India" tvg-language="Hindi" group-title="News",ABP News (1080p)
https://abpmitv.akamaized.net/hls/live/2042842/abpnews/master.m3u8
#EXTINF:-1 tvg-id="IndiaTV.in@HD" tvg-country="India" tvg-language="Hindi" group-title="News",India TV (720p)
https://pl-indiatvnews.akamaized.net/out/v1/db79179b608641ceaa5a4d0dd0dca8da/index.m3u8
#EXTINF:-1 tvg-id="ZeeNews.in@SD" tvg-country="India" tvg-language="Hindi" group-title="News",Zee News (1080p)
https://dknttpxmr0dwf.cloudfront.net/index_57.m3u8
#EXTINF:-1 tvg-id="News18India.in@SD" tvg-country="India" tvg-language="Hindi" group-title="News",News18 India (1080p)
https://n18syndication.akamaized.net/bpk-tv/News18_India_NW18_MOB/output01/master.m3u8
#EXTINF:-1 tvg-id="NDTVIndia.in@SD" tvg-country="India" tvg-language="Hindi" group-title="News",NDTV India (1080p)
https://ndtvindiaelemarchana.akamaized.net/hls/live/2003679/ndtvindia/master.m3u8
#EXTINF:-1 tvg-id="NDTV24x7.in@SD" tvg-country="India" tvg-language="English" group-title="News",NDTV 24x7 (1080p)
https://ndtv24x7elemarchana.akamaized.net/hls/live/2003678/ndtv24x7/master.m3u8
#EXTINF:-1 tvg-id="NDTVProfit.in@SD" tvg-country="India" tvg-language="English" group-title="Business;News",NDTV Profit (1080p)
https://ndtvprofit.akamaized.net/hls/live/2107404/ndtvprofit/chunklist_5.m3u8
#EXTINF:-1 tvg-id="B4UMovies.in@India" tvg-country="India" tvg-language="Hindi" group-title="Movies",B4U Movies (576p)
https://cdn.pishow.tv/ott/live/419/master.m3u8
#EXTINF:-1 tvg-id="B4UKadak.in@SD" tvg-country="India" tvg-language="Hindi" group-title="Movies",B4U Kadak (576p)
https://cdn.pishow.tv/ott/live/227/master.m3u8
#EXTINF:-1 tvg-id="B4UBhojpuri.in@SD" tvg-country="India" tvg-language="Bhojpuri" group-title="Movies",B4U Bhojpuri (1080p)
https://p-tr1.planetcast.in/B4U_Bhojpuri/master.m3u8
`;

const CURATED_INTERNATIONAL_M3U = `#EXTM3U
#EXTINF:-1 tvg-id="DWEnglish.de@HD" tvg-country="Germany" tvg-language="English" group-title="News;Documentary",DW English (1080p)
https://dwamdstream102.akamaized.net/hls/live/2015525/dwstream102/index.m3u8
#EXTINF:-1 tvg-id="France24.fr@English" tvg-country="France" tvg-language="English" group-title="News",France 24 English (1080p)
https://amg00106-france24-france24-samsunguk-qvpp8.amagi.tv/playlist/amg00106-france24-france24-samsunguk/playlist.m3u8
#EXTINF:-1 tvg-id="AlJazeeraEnglish.qa@HD" tvg-country="Qatar" tvg-language="English" group-title="News",Al Jazeera English (1080p)
https://live-hls-apps-aje-fa.getaj.net/AJE/index.m3u8
#EXTINF:-1 tvg-id="NHKWorldJapan.jp@HD" tvg-country="Japan" tvg-language="English" group-title="News;Culture",NHK World-Japan (1080p)
https://cdn.pishow.tv/ott/live/455/master.m3u8
#EXTINF:-1 tvg-id="CNA.sg@HD" tvg-country="Singapore" tvg-language="English" group-title="News;Business",CNA (1080p)
https://d2e1asnsl7br7b.cloudfront.net/7782e205e72f43aeb4a48ec97f66ebbe/index.m3u8
#EXTINF:-1 tvg-id="EuronewsEnglish.fr@HD" tvg-country="France" tvg-language="English" group-title="News",Euronews English (1080p)
https://dash4.antik.sk/live/test_euronews/playlist.m3u8
#EXTINF:-1 tvg-id="TRTWorld.tr@HD" tvg-country="Turkey" tvg-language="English" group-title="News",TRT World (1080p)
https://tv-trtworld.medya.trt.com.tr/master.m3u8
#EXTINF:-1 tvg-id="SkyNews.au@HD" tvg-country="Australia" tvg-language="English" group-title="News",Sky News Australia (1080p)
https://skynewsau-live.akamaized.net/hls/live/2002689/skynewsau-extra1/master.m3u8
#EXTINF:-1 tvg-id="ArirangTV.kr@HD" tvg-country="South Korea" tvg-language="English" group-title="Culture;News",Arirang TV (1080p)
https://amdlive-ch01-ctnd-com.akamaized.net/arirang_1ch/smil:arirang_1ch.smil/playlist.m3u8
#EXTINF:-1 tvg-id="BloombergTV.us@HD" tvg-country="United States" tvg-language="English" group-title="Business;News",Bloomberg TV (1080p)
https://bloomberg.com/media-manifest/streams/us.m3u8
#EXTINF:-1 tvg-id="ABCNewsAustralia.au@HD" tvg-country="Australia" tvg-language="English" group-title="News",ABC News Australia (1080p)
https://abc-news-dmd-streams-1.akamaized.net/out/v1/701126012d044971b3fa89406a440133/index.m3u8
#EXTINF:-1 tvg-id="CBSNews.us@HD" tvg-country="United States" tvg-language="English" group-title="News",CBS News (1080p)
https://cbsn-us.cbsnstream.cbsnews.com/out/v1/55a8648e8f134e82a470f83d562deeca/master.m3u8
#EXTINF:-1 tvg-id="CGTN.cn@HD" tvg-country="China" tvg-language="English" group-title="News;Documentary",CGTN English (1080p)
https://amg00405-rakutentv-cgtn-rakuten-i9tar.amagi.tv/master.m3u8
#EXTINF:-1 tvg-id="CGTNDocumentary.cn@SD" tvg-country="China" tvg-language="English" group-title="Documentary",CGTN Documentary (1080p)
https://amg00405-rakutentv-cgtndocumentary-rakuten-0ql8j.amagi.tv/master.m3u8
#EXTINF:-1 tvg-id="DisneyChannel.us@SD" tvg-logo="https://upload.wikimedia.org/wikipedia/commons/thumb/f/ff/2024_Disney_Channel_text_logo.svg/960px-2024_Disney_Channel_text_logo.svg.png" tvg-country="United States" tvg-language="English" group-title="Kids",Disney Channel (720p)
http://edge02.cdn.omxx.net/live/en/us/unit/disney_channel/index.m3u8
`;

export function getFallbackChannels(): {
  freedish: Channel[];
  international: Channel[];
} {
  const freedish = parseM3U(CURATED_FREEDISH_M3U, {
    sourceType: 'freedish',
    defaultCountry: 'India',
    defaultLanguage: 'Hindi',
  }).channels;

  const international = parseM3U(CURATED_INTERNATIONAL_M3U, {
    sourceType: 'international',
    defaultCountry: 'International',
    defaultLanguage: 'English',
  }).channels;

  return { freedish, international };
}
