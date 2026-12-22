/**
 * Arabic for the time zones a trainer picks from: every city offered before
 * they type (features/timezones), and the regions. The hundreds of rarer
 * cities the platform can name stay in their Latin spelling, which is how a
 * phone's own settings list them.
 */
export const zonesAr: Record<string, string> = {
  'Asia/Dubai': 'دبي', 'Asia/Riyadh': 'الرياض', 'Asia/Bahrain': 'البحرين', 'Asia/Muscat': 'مسقط', 'Asia/Qatar': 'قطر',
  'Asia/Kuwait': 'الكويت', 'Africa/Cairo': 'القاهرة', 'Asia/Amman': 'عمّان', 'Asia/Beirut': 'بيروت', 'Asia/Baghdad': 'بغداد',
  'Africa/Casablanca': 'الدار البيضاء', 'Africa/Tunis': 'تونس', 'Europe/Istanbul': 'إسطنبول', 'Europe/London': 'لندن',
  'Europe/Dublin': 'دبلن', 'Europe/Lisbon': 'لشبونة', 'Europe/Paris': 'باريس', 'Europe/Madrid': 'مدريد', 'Europe/Berlin': 'برلين',
  'Europe/Rome': 'روما', 'Europe/Amsterdam': 'أمستردام', 'Europe/Brussels': 'بروكسل', 'Europe/Zurich': 'زيورخ', 'Europe/Vienna': 'فيينا',
  'Europe/Stockholm': 'ستوكهولم', 'Europe/Oslo': 'أوسلو', 'Europe/Copenhagen': 'كوبنهاغن', 'Europe/Helsinki': 'هلسنكي',
  'Europe/Warsaw': 'وارسو', 'Europe/Prague': 'براغ', 'Europe/Athens': 'أثينا', 'Europe/Bucharest': 'بوخارست', 'Europe/Kiev': 'كييف',
  'Europe/Moscow': 'موسكو', 'Asia/Karachi': 'كراتشي', 'Asia/Kolkata': 'كولكاتا', 'Asia/Dhaka': 'دكا', 'Asia/Colombo': 'كولومبو',
  'Asia/Kathmandu': 'كاتماندو', 'Asia/Bangkok': 'بانكوك', 'Asia/Singapore': 'سنغافورة', 'Asia/Kuala_Lumpur': 'كوالالمبور',
  'Asia/Jakarta': 'جاكرتا', 'Asia/Manila': 'مانيلا', 'Asia/Hong_Kong': 'هونغ كونغ', 'Asia/Shanghai': 'شنغهاي', 'Asia/Tokyo': 'طوكيو',
  'Asia/Seoul': 'سول', 'Australia/Perth': 'بيرث', 'Australia/Adelaide': 'أديلايد', 'Australia/Brisbane': 'بريزبن', 'Australia/Sydney': 'سيدني',
  'Australia/Melbourne': 'ملبورن', 'Pacific/Auckland': 'أوكلاند', 'Africa/Lagos': 'لاغوس', 'Africa/Nairobi': 'نيروبي',
  'Africa/Johannesburg': 'جوهانسبرغ', 'America/Halifax': 'هاليفاكس', 'America/Toronto': 'تورونتو', 'America/New_York': 'نيويورك',
  'America/Chicago': 'شيكاغو', 'America/Denver': 'دنفر', 'America/Phoenix': 'فينيكس', 'America/Los_Angeles': 'لوس أنجلوس',
  'America/Vancouver': 'فانكوفر', 'America/Anchorage': 'أنكوراج', 'Pacific/Honolulu': 'هونولولو', 'America/Mexico_City': 'مكسيكو سيتي',
  'America/Bogota': 'بوغوتا', 'America/Lima': 'ليما', 'America/Santiago': 'سانتياغو', 'America/Sao_Paulo': 'ساو باولو',
  'America/Argentina/Buenos_Aires': 'بوينس آيرس',
};

export const regionsAr: Record<string, string> = {
  Africa: 'أفريقيا', America: 'الأمريكتان', Antarctica: 'القارة القطبية الجنوبية', Arctic: 'القطب الشمالي', Asia: 'آسيا',
  Atlantic: 'المحيط الأطلسي', Australia: 'أستراليا', Europe: 'أوروبا', Indian: 'المحيط الهندي', Pacific: 'المحيط الهادئ',
};
