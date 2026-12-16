#include <string.h>
typedef struct { unsigned long long total, free, used; } mem_t;
typedef struct { unsigned int gpu, memory; } util_t;
static int calls = 0;
int nvmlInit_v2(void) { return 0; }
int nvmlDeviceGetCount_v2(unsigned int *n) { *n = 1; return 0; }
int nvmlDeviceGetHandleByIndex_v2(unsigned int i, void **h) { *h = (void *)0x1234; return 0; }
int nvmlDeviceGetName(void *h, char *b, unsigned int n) { strncpy(b, "NVIDIA GeForce GTX 1050", n); return 0; }
int nvmlDeviceGetMemoryInfo(void *h, mem_t *m) { m->total = 2048ULL << 20; m->used = (700ULL + 10 * (calls++ % 5)) << 20; m->free = m->total - m->used; return 0; }
int nvmlDeviceGetUtilizationRates(void *h, util_t *u) { u->gpu = 37; u->memory = 10; return 0; }
