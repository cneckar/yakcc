// A thread_local global and a thread_local static local (#1564): one per thread in a program of
// several, so refused unless the shave is told the program is single-threaded.
thread_local int yk_count = 1;
extern thread_local int yk_elsewhere;

int yk_bump() { return ++yk_count; }

int yk_local() {
  static thread_local int calls = 0;
  return ++calls;
}

int yk_other() { return yk_elsewhere; }

int yk_plain(int x) { return x + 1; }
