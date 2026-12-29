/** 构建期注入的全局常量（见 vite.config.ts 的 define 字段） */

/** 应用版本号，来源：根 package.json 的 version */
declare const __APP_VERSION__: string;

/** 本次构建时间，格式 YYMMDDTHH（本地时区），如 261023T12 —— 版本号右侧的日期戳 */
declare const __BUILD_TIME__: string;
