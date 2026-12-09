// Loaded as a required dependency of ffmpeg-relay, before libc. FFmpeg's
// HTTP(S) transport (including HLS, redirects and reconnects) reaches the
// network through libavformat's TCP connect(), with an already resolved address.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

static int blocked_v4(uint32_t address)
{
    // Keep in sync with the relay admission policy in apps/api/src/lib/safeFetch.ts.
    static const struct { uint32_t base; unsigned bits; } ranges[] = {
        {0x00000000, 8},  {0x0a000000, 8},  {0x64400000, 10}, {0x7f000000, 8},
        {0xa9fe0000, 16}, {0xac100000, 12}, {0xc0000000, 24}, {0xc0a80000, 16},
        {0xc6120000, 15}, {0xe0000000, 4},  {0xf0000000, 4},
    };
    address = ntohl(address);
    for (size_t i = 0; i < sizeof(ranges) / sizeof(*ranges); i++)
        if (address >> (32 - ranges[i].bits) == ranges[i].base >> (32 - ranges[i].bits))
            return 1;
    return 0;
}

static int blocked_v6(const struct in6_addr *address)
{
    if (IN6_IS_ADDR_V4MAPPED(address)) {
        uint32_t mapped;
        memcpy(&mapped, address->s6_addr + 12, sizeof(mapped));
        return blocked_v4(mapped);
    }
    static const struct { unsigned char base[16]; unsigned bits; } ranges[] = {
        {{0}, 96},                              // IPv4-compatible, unspecified and loopback
        {{0xfc}, 7},                           // Unique local
        {{0xfe, 0x80}, 10}, {{0xfe, 0xc0}, 10}, // Link-local and site-local
        {{0xff}, 8},                           // Multicast
        {{[8] = 0xff, [9] = 0xff}, 96},         // IPv4-translated (SIIT)
        {{0x00, 0x64, 0xff, 0x9b}, 96},         // NAT64
        {{0x00, 0x64, 0xff, 0x9b, 0x00, 0x01}, 48},
        {{0x20, 0x02}, 16}, {{0x20, 0x01}, 32}, // 6to4 and Teredo
    };
    for (size_t i = 0; i < sizeof(ranges) / sizeof(*ranges); i++) {
        unsigned bytes = ranges[i].bits / 8;
        unsigned bits = ranges[i].bits % 8;
        if (memcmp(address->s6_addr, ranges[i].base, bytes) == 0 &&
            (!bits || (address->s6_addr[bytes] ^ ranges[i].base[bytes]) >> (8 - bits) == 0))
            return 1;
    }
    return 0;
}

int connect(int fd, const struct sockaddr *address, socklen_t length)
{
    const char *allow_private = getenv("RELAY_ALLOW_PRIVATE_NETWORKS");
    if (address && length >= sizeof(address->sa_family) &&
        (!allow_private || strcmp(allow_private, "true") != 0)) {
        if ((address->sa_family == AF_INET &&
             (length < sizeof(struct sockaddr_in) ||
              blocked_v4(((const struct sockaddr_in *)address)->sin_addr.s_addr))) ||
            (address->sa_family == AF_INET6 &&
             (length < sizeof(struct sockaddr_in6) ||
              blocked_v6(&((const struct sockaddr_in6 *)address)->sin6_addr)))) {
            errno = EACCES;
            return -1;
        }
    }
    int (*next_connect)(int, const struct sockaddr *, socklen_t) = dlsym(RTLD_NEXT, "connect");
    if (!next_connect) {
        errno = ENOSYS;
        return -1;
    }
    return next_connect(fd, address, length);
}
