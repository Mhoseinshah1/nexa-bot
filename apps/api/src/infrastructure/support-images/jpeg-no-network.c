#define _GNU_SOURCE
#include <errno.h>
#include <limits.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__x86_64__)
#define NEXA_AUDIT_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define NEXA_AUDIT_ARCH AUDIT_ARCH_AARCH64
#else
#error Unsupported support image decoder architecture
#endif

#define DENY_SYSCALL(syscall) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (syscall), 0, 1), \
  BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)

int main(int argc, char **argv) {
  const unsigned int denied_abi_base = 0x40000000u;
  struct sock_filter filter[] = {
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, NEXA_AUDIT_ARCH, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
    /* Disallow x32 and other non-native syscall number spaces. */
    BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, denied_abi_base, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    DENY_SYSCALL(SYS_socket),
    DENY_SYSCALL(SYS_socketpair),
    DENY_SYSCALL(SYS_connect),
    DENY_SYSCALL(SYS_bind),
    DENY_SYSCALL(SYS_listen),
    DENY_SYSCALL(SYS_accept),
    DENY_SYSCALL(SYS_accept4),
    DENY_SYSCALL(SYS_sendto),
    DENY_SYSCALL(SYS_recvfrom),
    DENY_SYSCALL(SYS_sendmsg),
    DENY_SYSCALL(SYS_recvmsg),
    DENY_SYSCALL(SYS_sendmmsg),
    DENY_SYSCALL(SYS_recvmmsg),
    /* Prevent indirect socket creation or borrowing descriptors from another process. */
    DENY_SYSCALL(SYS_io_uring_setup),
    DENY_SYSCALL(SYS_io_uring_register),
    DENY_SYSCALL(SYS_io_uring_enter),
    DENY_SYSCALL(SYS_pidfd_getfd),
    DENY_SYSCALL(SYS_ptrace),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog program = {
    .len = (unsigned short)(sizeof(filter) / sizeof(filter[0])),
    .filter = filter,
  };

  /* Only stdin/stdout/stderr pipes cross the boundary. Refuse to decode if setup fails. */
  if (argc < 2 || argv[1][0] != '/' || syscall(SYS_close_range, 3u, UINT_MAX, 0u) != 0 ||
      prctl(PR_SET_NO_NEW_PRIVS, 1L, 0L, 0L, 0L) != 0 ||
      prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program) != 0) {
    return 125;
  }
  execv(argv[1], argv + 1);
  return 125;
}
