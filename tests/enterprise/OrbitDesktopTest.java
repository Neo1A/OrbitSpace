package com.enterpriseplatforms;
import com.enterpriseplatforms.entity.*;
import com.enterpriseplatforms.repository.AppUserRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT, properties={"spring.datasource.url=jdbc:h2:mem:orbit-desktop;MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE","server.address=127.0.0.1","enterprise-platforms.security.test-bypass=false"})
@ActiveProfiles("test")
class OrbitDesktopTest{
 @LocalServerPort int port;
 @Autowired AppUserRepository users;
 @Autowired PasswordEncoder encoder;
 @Test void desktop() throws Exception{
  var password=java.util.UUID.randomUUID().toString();
  AppUser user=new AppUser();
  user.setUsername("orbit-fixture");user.setDisplayName("fixture");
  user.setRole(UserRole.USER);user.setAccountScope(AccountScope.FILES_ONLY);
  user.setEnabled(true);user.setPasswordHash(encoder.encode(password));users.saveAndFlush(user);
  var cmd=new ProcessBuilder(System.getenv("ORBIT_TEST_EXE"),"--exact","cloud::tests::isolated_enterprise","--ignored","--nocapture");
  cmd.environment().put("ORBIT_TEST_PORT",Integer.toString(port));
  var p=cmd.redirectErrorStream(true).start();
  try(var out=p.getOutputStream()){out.write((password+"\n").getBytes());}
  assertTrue(p.waitFor(40,java.util.concurrent.TimeUnit.SECONDS));
  String result=new String(p.getInputStream().readAllBytes());
  System.out.println(result);assertTrue(result.contains("1 passed"));assertEquals(0,p.exitValue());
 }
}
