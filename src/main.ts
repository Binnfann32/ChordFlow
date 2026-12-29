import './styles.css';
import { bootTrainer } from './app';
import { initDiskSync } from './diskSync';
import { reloadStats } from './stats';

// 先把练习数据从磁盘同步到 localStorage，再启动界面。
// app.ts / stats.ts 在模块加载期就读本地存储（loadState / loadStats），所以这里必须等同步结束；
// 本地服务不在（vite dev、纯静态托管）时会立即返回，不拖慢启动。
void initDiskSync().finally(() => {
  // stats 的模块级快照在 import 期就读过了，同步回来后要重读一次
  reloadStats();
  bootTrainer();
});