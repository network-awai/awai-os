// x86_64 only (AWAI-5074): puts the CPU library with the fast instructions in the place of the plain one.
//
// libggml-cpu.so is linked, needs only what every x86_64 Android has, and is registered as soon as ggml is used.
// libggml-cpu-fast.so is the same source built with AVX, AVX2, FMA, F16C and BMI2. The plain library is given up
// only after the fast one is loaded and registered, so whatever goes wrong before that leaves it in use.
//
// The fast library is opened by its full path beside this library, inside the installed app. No name is searched
// for, and no path comes from outside: not from a setting, the environment, a file or a caller.
#include "ggml-backend.h"
#include <cpuid.h>
#include <dlfcn.h>
#include <jni.h>
#include <mutex>
#include <string>
namespace {
enum Used : jint { FAST = 0, PLAIN_OLD_CPU = 1, PLAIN_NOT_LOADED = 2 };
// Clang has no name for it in __builtin_cpu_supports. It uses the registers that "avx" below asks about.
bool has_f16c(){unsigned a=0,b=0,c=0,d=0;return __get_cpuid(1,&a,&b,&c,&d)&&(c&bit_F16C);}
bool can_run_fast(){
 // Also asks whether the system saves the wide registers, which the check in ggml leaves out.
 __builtin_cpu_init();
 return __builtin_cpu_supports("avx")&&__builtin_cpu_supports("avx2")&&__builtin_cpu_supports("fma")&&__builtin_cpu_supports("bmi2")&&has_f16c();
}
Used choose(){
 if(!can_run_fast())return PLAIN_OLD_CPU;
 Dl_info self{};
 if(!dladdr(reinterpret_cast<void*>(&choose),&self)||!self.dli_fname)return PLAIN_NOT_LOADED;
 std::string path=self.dli_fname;auto slash=path.rfind('/');
 if(path[0]!='/'||slash==std::string::npos)return PLAIN_NOT_LOADED;
 path.replace(slash+1,std::string::npos,"libggml-cpu-fast.so");
 auto plain=ggml_backend_reg_by_name("CPU");
 auto fast=ggml_backend_load(path.c_str());
 if(!fast)return PLAIN_NOT_LOADED;
 if(plain&&plain!=fast)ggml_backend_unload(plain);
 return FAST;
}
}
// Called once by CpuLibrary, right after the engine is loaded and before any model is.
extern "C" JNIEXPORT jint JNICALL Java_network_awai_murakumo_CpuLibrary_choose(JNIEnv*,jclass){
 static std::once_flag once;static Used used=PLAIN_NOT_LOADED;
 try{std::call_once(once,[]{used=choose();});}catch(...){}
 return used;
}
