"""供真实 spawn 子进程使用的合成样例。

子进程会先导入目标函数所在模块。只依赖标准库，避免 FastAPI 和 yt-dlp
的冷启动占用错误映射样例的时间，也让超时样例尽早进入模拟阻塞。
"""

import time
from multiprocessing.queues import Queue
from typing import Any


def sleeping_ytdlp_worker(
    _: str, __: dict[str, Any], result_queue: Queue
) -> None:
    """
    模拟外部平台长时间不返回的解析过程。
    """
    time.sleep(5)
    result_queue.put({"status": "ok", "raw_info": {"id": "late_result"}})


def bili_platform_rejected_worker(
    _: str, __: dict[str, Any], result_queue: Queue
) -> None:
    """
    模拟 B 站反爬或请求条件失败。
    """
    result_queue.put(
        {
            "status": "error",
            "error_type": "DownloadError",
            "message": "HTTP Error 412: Precondition Failed",
        }
    )


def youtube_requires_verification_worker(
    _: str, __: dict[str, Any], result_queue: Queue
) -> None:
    """
    模拟 YouTube 要求登录或机器人验证。
    """
    result_queue.put(
        {
            "status": "error",
            "error_type": "DownloadError",
            "message": "Sign in to confirm you're not a bot",
        }
    )
